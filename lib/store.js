// All data lives in memory for speed; Postgres is written only when something changes.
// (That keeps a free database asleep most of the day even though the router reports every 30 seconds.)
const crypto = require('crypto');
const TZ = 10800; // Tanzania, UTC+3
const now = () => Math.floor(Date.now() / 1000);
const day = t => new Date((t + TZ) * 1000).toISOString().slice(0, 10);
const routerMinToUnix = m => (m - 1036035360) * 60 - TZ; // minutes written by the router's expiry script
const DEFAULT_PACKAGES = [['1-day', 'SIKU 1', 1, 500], ['2-days', 'SIKU 2', 2, 1000], ['7-days', 'WIKI 1', 7, 3500], ['30-days', 'MWEZI 1', 30, 10000]];

class Store {
  constructor(pool) {
    this.db = pool; this.vouchers = new Map(); this.batches = new Map(); this.packages = new Map();
    this.commands = new Map(); this.history = []; this.settings = { wifi: 'Intaneti kama Bure', support: '0627182180' };
    this.router = null; this.online = []; this.needFull = true; this.lastFull = 0; this.lastHist = 0; this.lastFlush = now(); this.chain = Promise.resolve();
  }
  async init() {
    await this.db.query(`
      create table if not exists packages(profile text primary key, label text not null, days int not null, price int not null);
      create table if not exists batches(id serial primary key, profile text not null, price int not null, qty int not null, note text not null default '', created_at bigint not null);
      create table if not exists vouchers(code text primary key, profile text not null, price int not null, batch_id int references batches(id), status text not null default 'new',
        on_router boolean not null default false, created_at bigint not null, sold_at bigint, started_at bigint, expires_at bigint, mac text, bytes_in bigint not null default 0, bytes_out bigint not null default 0);
      create table if not exists commands(id serial primary key, verb text not null, code text not null, profile text, created_at bigint not null, done_at bigint, error text);
      create table if not exists kv(k text primary key, v jsonb not null);`);
    if (!(await this.db.query('select 1 from packages limit 1')).rowCount)
      for (const p of DEFAULT_PACKAGES) await this.db.query('insert into packages values($1,$2,$3,$4) on conflict do nothing', p);
    const n = v => v == null ? null : Number(v);
    for (const p of (await this.db.query('select * from packages')).rows) this.packages.set(p.profile, p);
    for (const b of (await this.db.query('select * from batches')).rows) this.batches.set(b.id, { ...b, created_at: n(b.created_at) });
    for (const v of (await this.db.query('select * from vouchers')).rows)
      this.vouchers.set(v.code, { ...v, created_at: n(v.created_at), sold_at: n(v.sold_at), started_at: n(v.started_at), expires_at: n(v.expires_at), bytes_in: n(v.bytes_in), bytes_out: n(v.bytes_out) });
    for (const c of (await this.db.query('select * from commands where done_at is null order by id')).rows) this.commands.set(c.id, c);
    for (const r of (await this.db.query('select * from kv')).rows) {
      if (r.k === 'settings') Object.assign(this.settings, r.v);
      if (r.k === 'history') this.history = r.v.filter(h => h[0] > now() - 86400);
    }
  }
  // Run writes one after another so two requests can't interleave.
  lock(fn) { const p = this.chain.then(fn); this.chain = p.catch(() => {}); return p; }
  async tx(fn) {
    const c = await this.db.connect();
    try { await c.query('begin'); const r = await fn(c); await c.query('commit'); return r; }
    catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
  }
  async save(v, c = this.db) {
    await c.query(`insert into vouchers(code,profile,price,batch_id,status,on_router,created_at,sold_at,started_at,expires_at,mac,bytes_in,bytes_out)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) on conflict(code) do update set price=$3,status=$5,on_router=$6,sold_at=$8,started_at=$9,expires_at=$10,mac=$11,bytes_in=$12,bytes_out=$13`,
      [v.code, v.profile, v.price, v.batch_id, v.status, v.on_router, v.created_at, v.sold_at, v.started_at, v.expires_at, v.mac, v.bytes_in, v.bytes_out]);
  }
  createBatch(profile, qty, note) {
    return this.lock(async () => {
      const p = this.packages.get(profile); if (!p) throw new Error('Unknown package');
      const codes = new Set();
      while (codes.size < qty) { const c = String(crypto.randomInt(10000000, 100000000)); if (!this.vouchers.has(c)) codes.add(c); }
      const list = [...codes], t = now();
      const { b, cmds } = await this.tx(async c => {
        const b = (await c.query('insert into batches(profile,price,qty,note,created_at) values($1,$2,$3,$4,$5) returning *', [profile, p.price, qty, note, t])).rows[0];
        await c.query(`insert into vouchers(code,profile,price,batch_id,created_at) select unnest($1::text[]),$2,$3,$4,$5`, [list, profile, p.price, b.id, t]);
        const cmds = (await c.query(`insert into commands(verb,code,profile,created_at) select 'add',unnest($1::text[]),$2,$3 returning *`, [list, profile, t])).rows;
        return { b, cmds };
      });
      this.batches.set(b.id, { ...b, created_at: t });
      for (const code of list) this.vouchers.set(code, { code, profile, price: p.price, batch_id: b.id, status: 'new', on_router: false, created_at: t, sold_at: null, started_at: null, expires_at: null, mac: null, bytes_in: 0, bytes_out: 0 });
      for (const c of cmds) this.commands.set(c.id, c);
      return b.id;
    });
  }
  async command(verb, code, profile = null) {
    for (const c of this.commands.values()) if (c.verb === verb && c.code === code) return;
    const c = (await this.db.query('insert into commands(verb,code,profile,created_at) values($1,$2,$3,$4) returning *', [verb, code, profile, now()])).rows[0];
    this.commands.set(c.id, c);
  }
  action(code, act) {
    return this.lock(async () => {
      const v = this.vouchers.get(code); if (!v) throw new Error('Voucher not found');
      const n = { ...v };
      if (act === 'sold') { if (v.status !== 'new' || v.sold_at) throw new Error('This voucher is already sold or used'); n.sold_at = now(); }
      else if (act === 'unsold') { if (v.status !== 'new') throw new Error('This voucher is already in use'); n.sold_at = null; }
      else if (act === 'free') n.price = 0;
      else if (act === 'kick' || act === 'unlock') { if (v.status !== 'active') throw new Error('This voucher is not in use'); await this.command(act, code); return v; }
      else if (act === 'remove') { if (!['new', 'active'].includes(v.status)) throw new Error('This voucher has already ended'); n.status = 'removed'; 
        for (const [id, c] of this.commands) if (c.code === code && c.verb === 'add') { await this.db.query('update commands set done_at=$1,error=$2 where id=$3', [now(), 'cancelled', id]); this.commands.delete(id); }
        await this.command('del', code); }
      else throw new Error('Unknown action');
      await this.save(n); this.vouchers.set(code, n); return n;
    });
  }
  setPackage(profile, price) {
    return this.lock(async () => { const p = this.packages.get(profile); if (!p) throw new Error('Unknown package');
      await this.db.query('update packages set price=$1 where profile=$2', [price, profile]); this.packages.set(profile, { ...p, price }); });
  }
  setSettings(s) {
    return this.lock(async () => { const n = { ...this.settings, ...s };
      await this.db.query(`insert into kv values('settings',$1) on conflict(k) do update set v=$1`, [n]); this.settings = n; });
  }
  flush() { this.lastFlush = now(); return this.db.query(`insert into kv values('history',$1) on conflict(k) do update set v=$1`, [JSON.stringify(this.history)]); }

  // One report from the router. Returns the text the router should act on.
  report(body) {
    return this.lock(async () => {
      const t = now(), rows = body.split('\n').map(l => l.replace(/\r$/, '').split('|')), S = rows.find(r => r[0] === 'S');
      if (!S || S.length < 12) throw new Error('bad report');
      const num = x => { const n = Number(String(x).replace(/\s/g, '')); return Number.isFinite(n) ? n : 0; };
      const prev = this.router, rx = num(S[8]), tx = num(S[9]), dt = prev ? t - prev.seen : 0;
      const r = { seen: t, name: S[2], clock: routerMinToUnix(num(S[3])), uptime: S[4], cpu: num(S[5]), mem: num(S[7]) ? Math.round(100 - 100 * num(S[6]) / num(S[7])) : 0, rx, tx, ip: S[10], down: prev?.down || 0, up: prev?.up || 0 };
      if (prev && dt >= 5 && dt < 600 && rx >= prev.rx && tx >= prev.tx) { r.down = (rx - prev.rx) * 8 / dt / 1e6; r.up = (tx - prev.tx) * 8 / dt / 1e6; }
      else if (prev && dt < 5) { r.rx = prev.rx; r.tx = prev.tx; r.seen = prev.seen; }
      const live = new Map(), started = new Map(), idle = new Map(), changed = new Map();
      for (const x of rows) {
        if (x[0] === 'A' && x.length >= 7) live.set(x[1], { code: x[1], ip: x[2], mac: x[3], uptime: x[4], in: num(x[5]), out: num(x[6]) });
        if (x[0] === 'U' && x.length >= 8) started.set(x[1], { profile: x[2], mac: x[3], exp: routerMinToUnix(num(x[4])), in: num(x[6]), out: num(x[7]) });
        if (x[0] === 'N' && x.length >= 3) idle.set(x[1], x[2]);
      }
      const full = rows.some(x => x[0] === 'F');
      const fresh = (code, profile) => {
        const p = this.packages.get(profile), test = !/^\d{6,12}$/.test(code); // names like "test2" are not real sales
        return { code, profile, price: test || !p ? 0 : p.price, batch_id: null, status: 'new', on_router: true, created_at: t, sold_at: null, started_at: null, expires_at: null, mac: null, bytes_in: 0, bytes_out: 0 };
      };
      for (const [code, u] of started) {
        const old = this.vouchers.get(code), v = old ? { ...old } : fresh(code, u.profile);
        if (v.status === 'removed' && [...this.commands.values()].some(c => c.code === code && c.verb === 'del')) continue;
        const days = parseInt(u.profile) || 1, start = u.exp - days * 86400;
        v.on_router = true; v.status = 'active'; v.expires_at = u.exp; v.started_at ||= Math.min(start, t); v.sold_at ||= v.started_at;
        if (u.mac) v.mac = u.mac;
        const l = live.get(code), bi = u.in + (l?.in || 0), bo = u.out + (l?.out || 0);
        const key = z => [z?.status, z?.expires_at, z?.mac, z?.on_router, z?.sold_at].join();
        v.bytes_in = Math.max(v.bytes_in, bi); v.bytes_out = Math.max(v.bytes_out, bo);
        if (!old || key(old) !== key(v)) changed.set(code, v); else this.vouchers.set(code, v); // data counters alone don't touch the database
      }
      for (const [code, profile] of idle) {
        const old = this.vouchers.get(code);
        if (!old) changed.set(code, fresh(code, profile)); else if (!old.on_router && old.status === 'new') changed.set(code, { ...old, on_router: true });
      }
      const acks = rows.filter(x => (x[0] === 'K' || x[0] === 'E') && this.commands.has(num(x[1])));
      for (const a of acks) { const c = this.commands.get(num(a[1])), v = changed.get(c.code) || this.vouchers.get(c.code);
        if (a[0] === 'K' && v) { if (c.verb === 'add') changed.set(c.code, { ...v, on_router: true }); if (c.verb === 'del') changed.set(c.code, { ...v, on_router: false }); if (c.verb === 'unlock') changed.set(c.code, { ...v, mac: null }); } }
      for (const [code, v] of this.vouchers) {
        if (changed.has(code)) continue;
        if (v.status === 'active' && !started.has(code)) changed.set(code, { ...v, status: v.expires_at <= t + 180 ? 'expired' : 'removed', on_router: false });
        else if (full && v.status === 'new' && v.on_router && !idle.has(code) && !started.has(code)) changed.set(code, { ...v, status: 'removed', on_router: false });
      }
      if (changed.size || acks.length) await this.tx(async c => {
        for (const v of changed.values()) await this.save(v, c);
        for (const a of acks) await c.query('update commands set done_at=$1,error=$2 where id=$3', [t, a[0] === 'E' ? 'failed on router' : null, num(a[1])]);
      });
      for (const [k, v] of changed) this.vouchers.set(k, v);
      for (const a of acks) this.commands.delete(num(a[1]));
      this.router = r; this.online = [...live.values()];
      if (full) { this.needFull = false; this.lastFull = t; } else if (t - this.lastFull > 3600) this.needFull = true;
      if (t - this.lastHist >= 300) { this.lastHist = t; this.history = this.history.filter(h => h[0] > t - 86400); this.history.push([t, live.size, +r.down.toFixed(2), +r.up.toFixed(2)]); }
      if (t - this.lastFlush > 3600) await this.flush();
      const out = [...this.commands.values()].slice(0, 40).map(c => `C|${c.id}|${c.verb}|${c.code}|${c.profile || ''}\n`);
      if (this.needFull) out.push('FULL\n');
      return out.join('') || 'OK\n';
    });
  }
  sales() { return [...this.vouchers.values()].filter(v => v.sold_at && v.price > 0 && !(v.status === 'removed' && !v.started_at)); }
  summary() {
    const t = now(), today = day(t), month = today.slice(0, 7), sales = this.sales(), by = {}, sum = f => sales.filter(f).reduce((a, v) => a + v.price, 0);
    for (let i = 29; i >= 0; i--) by[day(t - i * 86400)] = { amount: 0, count: 0 };
    for (const v of sales) { const d = by[day(v.sold_at)]; if (d) { d.amount += v.price; d.count++; } }
    const all = [...this.vouchers.values()], stock = all.filter(v => v.status === 'new' && !v.sold_at), week = Object.keys(by).slice(-7);
    const batches = [...this.batches.values()].map(b => { const vs = all.filter(v => v.batch_id === b.id), s = vs.filter(v => sales.includes(v));
      return { ...b, left: vs.filter(v => v.status === 'new' && !v.sold_at).length, waiting: vs.filter(v => v.status === 'new' && !v.on_router).length, sold: s.length, income: s.reduce((a, v) => a + v.price, 0) }; }).sort((a, b) => b.id - a.id);
    return {
      now: t, settings: this.settings, packages: [...this.packages.values()].sort((a, b) => a.days - b.days).map(p => ({ ...p, left: stock.filter(v => v.profile === p.profile).length, sold: sales.filter(v => v.profile === p.profile).length, income: sum(v => v.profile === p.profile) })),
      router: this.router && { ...this.router, connected: t - this.router.seen < 150 }, pending: this.commands.size,
      online: this.online.map(o => { const v = this.vouchers.get(o.code); return { ...o, profile: v?.profile, expires_at: v?.expires_at, used: Math.max(o.in + o.out, (v?.bytes_in || 0) + (v?.bytes_out || 0)) }; }),
      money: { today: sum(v => day(v.sold_at) === today), week: sum(v => week.includes(day(v.sold_at))), month: sum(v => day(v.sold_at).startsWith(month)), total: sum(() => true), stock: stock.reduce((a, v) => a + v.price, 0) },
      counts: { stock: stock.length, sold: all.filter(v => v.status === 'new' && v.sold_at).length, active: all.filter(v => v.status === 'active').length, expired: all.filter(v => v.status === 'expired').length, removed: all.filter(v => v.status === 'removed').length },
      activity: this.activity(),
      daily: Object.entries(by).map(([d, x]) => ({ d, ...x })), history: this.history, batches,
    };
  }
  activity() {
    const t = now(), e = [];
    for (const v of this.vouchers.values()) {
      const x = { code: v.code, profile: v.profile, price: v.price };
      if (v.started_at) e.push({ ...x, t: v.started_at, type: 'started' }); else if (v.sold_at && v.status === 'new') e.push({ ...x, t: v.sold_at, type: 'sold' });
      if (v.status === 'expired' && v.expires_at) e.push({ ...x, t: v.expires_at, type: 'finished' });
    }
    for (const b of this.batches.values()) e.push({ t: b.created_at, type: 'batch', id: b.id, qty: b.qty, profile: b.profile });
    return e.filter(x => x.t <= t).sort((a, b) => b.t - a.t).slice(0, 9);
  }
  list({ q = '', status = '', batch = '', page = 1 }) {
    const st = v => v.status === 'new' ? (v.sold_at ? 'sold' : 'new') : v.status, live = new Set(this.online.map(o => o.code));
    const r = [...this.vouchers.values()].filter(v => (!q || v.code.includes(q) || (v.mac || '').toLowerCase().includes(q.toLowerCase())) && (!status || (status === 'online' ? live.has(v.code) : st(v) === status)) && (!batch || v.batch_id === +batch))
      .sort((a, b) => (b.started_at || b.sold_at || b.created_at) - (a.started_at || a.sold_at || a.created_at) || (a.code < b.code ? -1 : 1));
    return { total: r.length, pages: Math.max(1, Math.ceil(r.length / 50)), rows: r.slice((page - 1) * 50, page * 50).map(v => ({ ...v, state: st(v), online: live.has(v.code) })) };
  }
}
module.exports = { Store, now, day };
