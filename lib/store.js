// All data lives in memory for speed; Postgres is written only when something changes.
// (That keeps a free database asleep most of the day even though the router reports every 30 seconds.)
const crypto = require('crypto'), Push = require('./push'), People = require('./people');
const TZ = 10800; // Tanzania, UTC+3
const OFFLINE = +process.env.OFFLINE_SECONDS || 300; // seconds without a report before the phone alert (a free web app sleeps after 15 quiet minutes, so this must be shorter)
const away = s => { const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.max(1, Math.floor(s % 3600 / 60)); return d ? `${d} d ${h} h` : h ? `${h} h ${Math.floor(s % 3600 / 60)} min` : `${m} min`; };
const clock = t => new Date((t + TZ) * 1000).toISOString().slice(11, 16);
const now = () => Math.floor(Date.now() / 1000);
const day = t => new Date((t + TZ) * 1000).toISOString().slice(0, 10);
const routerMinToUnix = m => (m - 1036035360) * 60 - TZ; // minutes written by the router's expiry script
const unixToRouterMin = t => (t + TZ) / 60 + 1036035360;
const DEFAULT_PACKAGES = [['1-day', 'SIKU 1', 1, 500], ['2-days', 'SIKU 2', 2, 1000], ['7-days', 'WIKI 1', 7, 3500], ['30-days', 'MWEZI 1', 30, 10000]];

class Store {
  constructor(pool) {
    this.db = pool; this.vouchers = new Map(); this.batches = new Map(); this.packages = new Map();
    this.commands = new Map(); this.history = []; this.settings = { wifi: 'Intaneti kama Bure', support: '0627182180' };
    this.agents = new Map(); this.payments = new Map(); this.renewals = new Map(); this.push = { subs: [] }; this.copied = 0; this.contact = 'https://intaneti-kama-bure.onrender.com';
    this.users = new Map(); this.events = []; this.peaks = {}; this.router = null; this.live = false; this.alerted = false; this.boot = now(); this.online = []; this.needFull = true; this.lastFull = 0; this.lastHist = 0; this.lastFlush = now(); this.chain = Promise.resolve();
  }
  async init() {
    await this.db.query(`
      create table if not exists packages(profile text primary key, label text not null, days int not null, price int not null);
      create table if not exists batches(id serial primary key, profile text not null, price int not null, qty int not null, note text not null default '', created_at bigint not null);
      create table if not exists vouchers(code text primary key, profile text not null, price int not null, batch_id int references batches(id), status text not null default 'new',
        on_router boolean not null default false, created_at bigint not null, sold_at bigint, started_at bigint, expires_at bigint, mac text, bytes_in bigint not null default 0, bytes_out bigint not null default 0);
      create table if not exists commands(id serial primary key, verb text not null, code text not null, profile text, created_at bigint not null, done_at bigint, error text);
      create table if not exists kv(k text primary key, v jsonb not null);
      create table if not exists agents(id serial primary key, name text not null, phone text not null default '', commission int not null default 0, active boolean not null default true, created_at bigint not null);
      create table if not exists payments(id serial primary key, agent_id int not null references agents(id), amount int not null, created_at bigint not null);
      create table if not exists renewals(id serial primary key, key text unique, code text not null references vouchers(code), profile text not null, price int not null, agent_id int references agents(id), commission int not null default 0,
        was bigint not null, until bigint not null, created_at bigint not null, undone_at bigint);
      alter table commands add column if not exists exp bigint;
      alter table batches add column if not exists agent_id int references agents(id);
      alter table batches add column if not exists commission int not null default 0;`);
    await this.db.query(People.SQL); await this.initPeople();
    if (!(await this.db.query('select 1 from packages limit 1')).rowCount)
      for (const p of DEFAULT_PACKAGES) await this.db.query('insert into packages values($1,$2,$3,$4) on conflict do nothing', p);
    const n = v => v == null ? null : Number(v);
    for (const p of (await this.db.query('select * from packages')).rows) this.packages.set(p.profile, p);
    for (const b of (await this.db.query('select * from batches')).rows) this.batches.set(b.id, { ...b, created_at: n(b.created_at), printed_at: n(b.printed_at) });
    for (const v of (await this.db.query('select * from vouchers')).rows)
      this.vouchers.set(v.code, { ...v, created_at: n(v.created_at), sold_at: n(v.sold_at), started_at: n(v.started_at), expires_at: n(v.expires_at), bytes_in: n(v.bytes_in), bytes_out: n(v.bytes_out) });
    for (const c of (await this.db.query('select * from commands where done_at is null order by id')).rows) this.commands.set(c.id, { ...c, exp: n(c.exp) });
    for (const r of (await this.db.query('select * from renewals order by id')).rows) this.renewals.set(r.id, { ...r, was: n(r.was), until: n(r.until), created_at: n(r.created_at), undone_at: n(r.undone_at) });
    for (const r of (await this.db.query('select * from kv')).rows) {
      if (r.k === 'settings') Object.assign(this.settings, r.v);
      if (r.k === 'push') this.push = r.v;
      if (r.k === 'peaks') this.peaks = r.v;
      if (r.k === 'copied') this.copied = r.v;
      if (r.k === 'router') { this.router = r.v.router; this.alerted = r.v.alerted; }
      if (r.k === 'history') this.history = r.v.filter(h => h[0] > now() - 86400);
    }
    if (!this.router && this.history.length) this.router = { seen: this.history.at(-1)[0], name: '', uptime: '', cpu: 0, mem: 0, rx: 0, tx: 0, ip: '', down: 0, up: 0 };
    for (const a of (await this.db.query('select * from agents')).rows) this.agents.set(a.id, { ...a, created_at: n(a.created_at) });
    for (const p of (await this.db.query('select * from payments')).rows) this.payments.set(p.id, { ...p, created_at: n(p.created_at) });
  }
  // Run writes one after another so two requests can't interleave.
  lock(fn) { const p = this.chain.then(fn); this.chain = p.catch(() => {}); return p; }
  async tx(fn) {
    const c = await this.db.connect();
    try { await c.query('begin'); const r = await fn(c); await c.query('commit'); return r; }
    catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
  }
  async save(v, c = this.db) {
    await c.query(`insert into vouchers(code,profile,price,batch_id,status,on_router,created_at,sold_at,started_at,expires_at,mac,bytes_in,bytes_out,sold_by,sale_key)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) on conflict(code) do update set price=$3,status=$5,on_router=$6,sold_at=$8,started_at=$9,expires_at=$10,mac=$11,bytes_in=$12,bytes_out=$13,sold_by=$14,sale_key=$15`,
      [v.code, v.profile, v.price, v.batch_id, v.status, v.on_router, v.created_at, v.sold_at, v.started_at, v.expires_at, v.mac, v.bytes_in, v.bytes_out, v.sold_by ?? null, v.sale_key ?? null]);
  }
  kv(k, v) { return this.db.query('insert into kv values($1,$2) on conflict(k) do update set v=$2', [k, JSON.stringify(v)]); }
  createBatch(profile, qty, note, agentId = null) {
    return this.lock(async () => {
      const p = this.packages.get(profile); if (!p) throw new Error('Unknown package');
      const g = agentId ? this.agents.get(agentId) : null; if (agentId && !g?.active) throw new Error('Agent not found');
      const codes = new Set();
      while (codes.size < qty) { const c = String(crypto.randomInt(10000000, 100000000)); if (!this.vouchers.has(c)) codes.add(c); }
      const list = [...codes], t = now();
      const { b, cmds } = await this.tx(async c => {
        const b = (await c.query('insert into batches(profile,price,qty,note,created_at,agent_id,commission) values($1,$2,$3,$4,$5,$6,$7) returning *', [profile, p.price, qty, note, t, g?.id ?? null, g?.commission ?? 0])).rows[0];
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
      else if (act === 'unsold') { if (v.status !== 'new') throw new Error('This voucher is already in use'); if (v.sold_by) throw new Error('A seller already showed this code to a customer. Remove it instead.'); n.sold_at = null; }
      else if (act === 'free') n.price = 0;
      else if (act === 'kick' || act === 'unlock') { if (v.status !== 'active') throw new Error('This voucher is not in use'); await this.command(act, code); return v; }
      else if (act === 'remove') { if (!['new', 'active'].includes(v.status)) throw new Error('This voucher has already ended'); n.status = 'removed'; 
        for (const [id, c] of this.commands) if (c.code === code && c.verb === 'add') { await this.db.query('update commands set done_at=$1,error=$2 where id=$3', [now(), 'cancelled', id]); this.commands.delete(id); }
        await this.command('del', code); }
      else throw new Error('Unknown action');
      await this.save(n); this.vouchers.set(code, n); return n;
    });
  }
  // Renewals. The router is always told the final end time, never "add days", so a message that arrives twice changes nothing.
  ends(v) { let e = v.expires_at; for (const c of this.commands.values()) if (c.verb === 'ext' && c.code === v.code) e = c.exp; return e; }
  lastRenewal(code) { let l = null; for (const r of this.renewals.values()) if (r.code === code && !r.undone_at) l = r; return l; }
  async sendEnd(c, v, exp) { return (await c.query("insert into commands(verb,code,profile,created_at,exp) values('ext',$1,$2,$3,$4) returning *", [v.code, v.profile, now(), exp])).rows[0]; }
  canRenew(v) { if (!v) throw new Error('Voucher not found'); if (!['active', 'expired'].includes(v.status)) throw new Error('Only a voucher that has been used can get more days');
    if (!(this.router?.v >= 3)) throw new Error('First paste the connection command from Setup into the MikroTik once more. Then you can add days.'); }
  renew(code, { profile, price, agentId, key, limit = false, fresh = () => {} }) {
    return this.lock(async () => {
      const dup = [...this.renewals.values()].find(r => r.key === key); if (dup) return dup.until; // the same press sent twice
      const v = this.vouchers.get(code), p = this.packages.get(profile), g = agentId ? this.agents.get(agentId) : null, t = now(); this.canRenew(v);
      if (!p) throw new Error('Unknown package'); if (agentId && !g?.active) throw new Error('Agent not found');
      const was = this.ends(v), until = Math.ceil((Math.max(t, was) + p.days * 86400) / 60) * 60; if (until > t + 400 * 86400) throw new Error('This voucher would run for more than 400 days'); if (limit) this.checkLimit(g, price, g.commission);
      const { r, c } = await this.tx(async q => ({ r: (await q.query('insert into renewals(key,code,profile,price,agent_id,commission,was,until,created_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *', [key, code, profile, price, g?.id ?? null, g?.commission ?? 0, was, until, t])).rows[0], c: await this.sendEnd(q, v, until) }));
      this.renewals.set(r.id, { ...r, was, until, created_at: t }); this.commands.set(c.id, { ...c, exp: until }); fresh(); return until;
    });
  }
  undoRenewal(code) {
    return this.lock(async () => {
      const v = this.vouchers.get(code), r = this.lastRenewal(code), t = now(); this.canRenew(v); if (!r || r.until <= t) throw new Error('There is no renewal to undo');
      const c = await this.tx(async q => { await q.query('update renewals set undone_at=$1 where id=$2', [t, r.id]); return this.sendEnd(q, v, r.was); });
      this.renewals.set(r.id, { ...r, undone_at: t }); this.commands.set(c.id, { ...c, exp: r.was }); return r.was;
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
  async flush() { this.lastFlush = now(); await this.kv('history', this.history); await this.kv('peaks', this.peaks); await this.saveRouter(); }
  saveRouter() { return this.router ? this.kv('router', { router: this.router, alerted: this.alerted }) : null; }

  // Phone alerts
  subscribe(sub) {
    return this.lock(async () => {
      const u = new URL(sub?.endpoint); if (u.protocol !== 'https:' || !sub.keys?.p256dh || !sub.keys?.auth) throw new Error('This browser did not give a valid address for alerts');
      const subs = this.push.subs.filter(s => s.endpoint !== sub.endpoint).slice(-9); subs.push({ endpoint: sub.endpoint, keys: { p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) }, since: now() });
      const n = { ...this.push, subs }; await this.kv('push', n); this.push = n;
    });
  }
  unsubscribe(gone) { return this.lock(async () => { const n = { ...this.push, subs: this.push.subs.filter(s => !gone.includes(s.endpoint)) }; await this.kv('push', n); this.push = n; }); }
  pushKey() { return this.lock(async () => { if (!this.push.publicKey) { const n = { ...this.push, ...Push.newKeys() }; await this.kv('push', n); this.push = n; } return this.push.publicKey; }); }
  async notify(title, body) {
    if (!this.push.subs.length) return { sent: 0, failed: 0, gone: [] };
    const r = await Push.send(this.push, { title, body }, this.contact); if (r.gone.length) await this.unsubscribe(r.gone); return r;
  }
  // Called every 30 seconds. One alert when the router goes silent, one when it is back.
  async watch() {
    const t = now(), r = this.router; if (this.alerted || !r || t - r.seen < OFFLINE || t - this.boot < OFFLINE) return;
    const x = await this.notify('Hotspot is offline', `No report from the MikroTik since ${clock(r.seen)}. Check its power, its internet cable and the fibre box.`);
    if (x.failed && !x.sent) return; // try again in 30 seconds
    if (this.router.seen === r.seen) { this.alerted = true; await this.saveRouter(); }
  }

  // Backups: everything needed to rebuild the records. No passwords or keys.
  backup() { const l = m => [...m.values()]; return { app: 'hotspot-dashboard', version: 1, t: now(), settings: this.settings, packages: l(this.packages), agents: l(this.agents), batches: l(this.batches), vouchers: l(this.vouchers), payments: l(this.payments), renewals: l(this.renewals) }; }
  copiedToRouter() { return this.lock(async () => { const t = now(); await this.kv('copied', t); this.copied = t; }); }
  restore(d) {
    return this.lock(async () => {
      if (d && !d.renewals) d = { ...d, renewals: [] }; // backups made before renewals existed
      const T = { packages: ['profile', 'label', 'days', 'price'], agents: ['id', 'name', 'phone', 'commission', 'active', 'created_at', 'max_owe'], batches: ['id', 'profile', 'price', 'qty', 'note', 'created_at', 'agent_id', 'commission', 'printed_at'],
        vouchers: ['code', 'profile', 'price', 'batch_id', 'status', 'on_router', 'created_at', 'sold_at', 'started_at', 'expires_at', 'mac', 'bytes_in', 'bytes_out', 'sold_by', 'sale_key'], payments: ['id', 'agent_id', 'amount', 'created_at'], renewals: ['id', 'key', 'code', 'profile', 'price', 'agent_id', 'commission', 'was', 'until', 'created_at', 'undone_at'] };
      if (d?.app !== 'hotspot-dashboard' || d.version !== 1 || Object.keys(T).some(k => !Array.isArray(d[k])) || !d.packages.length) throw new Error('This is not a backup from this dashboard');
      if (d.vouchers.some(v => !/^[\w.-]{1,40}$/.test(v.code) || !['new', 'active', 'expired', 'removed'].includes(v.status))) throw new Error('This backup file is damaged');
      const s = { wifi: String(d.settings?.wifi || this.settings.wifi).slice(0, 32), support: String(d.settings?.support || this.settings.support).slice(0, 32) };
      await this.tx(async c => {
        await c.query('delete from commands; delete from renewals; delete from payments; delete from vouchers; delete from batches; delete from agents; delete from packages');
        for (const [k, f] of Object.entries(T)) await c.query(`insert into ${k}(${f}) select ${f} from jsonb_populate_recordset(null::${k}, $1::jsonb)`, [JSON.stringify(d[k])]);
        for (const k of ['agents', 'batches', 'payments', 'renewals']) await c.query(`select setval(pg_get_serial_sequence('${k}','id'), coalesce((select max(id) from ${k}), 0) + 1, false)`);
        await c.query("insert into commands(verb,code,profile,created_at) select 'add',code,profile,$1 from vouchers where status='new' and not on_router", [now()]);
        await c.query("insert into commands(verb,code,profile,created_at,exp) select 'ext',v.code,v.profile,$1,r.until from (select distinct on (code) * from renewals where undone_at is null order by code, id desc) r join vouchers v on v.code=r.code where v.status in ('active','expired') and r.until > v.expires_at + 60 and r.until > $1", [now()]);
        await c.query("insert into kv values('settings',$1) on conflict(k) do update set v=$1", [JSON.stringify(s)]);
      });
      const keep = { router: this.router, alerted: this.alerted, history: this.history };
      for (const k of [...Object.keys(T), 'commands']) this[k].clear();
      await this.init(); Object.assign(this, keep, { needFull: true });
    });
  }

  // Agents: shops that sell vouchers for you. They owe the price of what was sold, less their commission, less what they paid.
  saveAgent(id, a) {
    return this.lock(async () => {
      if (id && !this.agents.get(id)?.active) throw new Error('Agent not found');
      if ([...this.agents.values()].some(x => x.active && x.id !== id && x.name.toLowerCase() === a.name.toLowerCase())) throw new Error('You already have an agent with this name');
      const q = id ? await this.db.query('update agents set name=$1,phone=$2,commission=$3,max_owe=$4 where id=$5 returning *', [a.name, a.phone, a.commission, a.max_owe, id])
        : await this.db.query('insert into agents(name,phone,commission,max_owe,created_at) values($1,$2,$3,$4,$5) returning *', [a.name, a.phone, a.commission, a.max_owe, now()]);
      const g = { ...q.rows[0], created_at: Number(q.rows[0].created_at) }; this.agents.set(g.id, g); return g.id;
    });
  }
  removeAgent(id) {
    return this.lock(async () => {
      const g = this.agentStats().find(a => a.id === id); if (!g) throw new Error('Agent not found');
      if (g.owes || g.left) throw new Error(g.owes ? 'Settle the money with this agent first' : 'This agent still has unsold vouchers. Remove or move those first.');
      await this.db.query('update agents set active=false where id=$1', [id]); this.agents.set(id, { ...this.agents.get(id), active: false });
      for (const u of this.users.values()) if (u.agent_id === id && u.active) await this.setUser(u.id, { active: false, epoch: u.epoch + 1 });
    });
  }
  pay(id, amount) {
    return this.lock(async () => { if (!this.agents.get(id)?.active) throw new Error('Agent not found');
      const p = (await this.db.query('insert into payments(agent_id,amount,created_at) values($1,$2,$3) returning *', [id, amount, now()])).rows[0]; this.payments.set(p.id, { ...p, created_at: Number(p.created_at) }); });
  }
  unpay(id) { return this.lock(async () => { if (!this.payments.has(id)) throw new Error('Payment not found'); await this.db.query('delete from payments where id=$1', [id]); this.payments.delete(id); }); }
  printed(id) { return this.lock(async () => { const b = this.batches.get(id); if (!b || b.printed_at) return; const t = now(); await this.db.query('update batches set printed_at=$1 where id=$2', [t, id]); this.batches.set(id, { ...b, printed_at: t }); }); }
  moveBatch(id, agentId) {
    return this.lock(async () => {
      const b = this.batches.get(id), g = agentId ? this.agents.get(agentId) : null; if (!b) throw new Error('Batch not found'); if (agentId && !g?.active) throw new Error('Agent not found');
      if (this.sales().some(v => v.batch_id === id)) throw new Error('This batch already has sales, so it stays where it is');
      await this.db.query('update batches set agent_id=$1,commission=$2 where id=$3', [g?.id ?? null, g?.commission ?? 0, id]); this.batches.set(id, { ...b, agent_id: g?.id ?? null, commission: g?.commission ?? 0 });
    });
  }
  agentStats() {
    const by = new Map([...this.agents.values()].filter(a => a.active).map(a => [a.id, { ...a, sold: 0, left: 0, sales: 0, earned: 0, paid: 0, payments: [] }])), of = v => { const b = this.batches.get(v.batch_id); return b && [b, by.get(b.agent_id)]; };
    for (const v of this.sales()) { const [b, a] = v.renewal ? [v, by.get(v.agent_id)] : of(v) || []; if (a) { a.sold++; a.sales += v.price; a.earned += Math.round(v.price * b.commission / 100); } }
    for (const v of this.vouchers.values()) if (v.status === 'new' && !v.sold_at) { const [, a] = of(v) || []; if (a) a.left++; }
    for (const p of [...this.payments.values()].sort((x, y) => y.id - x.id)) { const a = by.get(p.agent_id); if (a) { a.paid += p.amount; if (a.payments.length < 5) a.payments.push({ id: p.id, amount: p.amount, t: p.created_at }); } }
    return [...by.values()].map(a => ({ ...a, owes: a.sales - a.earned - a.paid })).sort((x, y) => y.owes - x.owes || (x.name < y.name ? -1 : 1));
  }

  // One report from the router. Returns the text the router should act on.
  report(body) {
    return this.lock(async () => {
      const t = now(), rows = body.split('\n').map(l => l.replace(/\r$/, '').split('|')), S = rows.find(r => r[0] === 'S');
      if (!S || S.length < 12) throw new Error('bad report');
      const num = x => { const n = Number(String(x).replace(/\s/g, '')); return Number.isFinite(n) ? n : 0; };
      const prev = this.router, rx = num(S[8]), tx = num(S[9]), dt = prev ? t - prev.seen : 0;
      const r = { seen: t, name: S[2], clock: routerMinToUnix(num(S[3])), uptime: S[4], cpu: num(S[5]), mem: num(S[7]) ? Math.round(100 - 100 * num(S[6]) / num(S[7])) : 0, rx, tx, ip: S[10], v: num(S[1]), blocked: num(S[11]), down: prev?.down || 0, up: prev?.up || 0 };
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
        v.mac = /^(00:){5}00$|^$/.test(u.mac) ? null : u.mac; // the one phone this voucher is locked to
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
        if (a[0] === 'K' && v) { if (c.verb === 'add') changed.set(c.code, { ...v, on_router: true }); if (c.verb === 'del') changed.set(c.code, { ...v, on_router: false }); if (c.verb === 'unlock') changed.set(c.code, { ...v, mac: null }); if (c.verb === 'ext') changed.set(c.code, { ...v, expires_at: c.exp }); } }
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
      const first = !this.live, back = this.alerted && prev; this.live = true; this.alerted = false;
      this.router = r; this.online = [...live.values()];
      if (first || back) await this.saveRouter();
      if (back) this.notify('Hotspot is back online', `It was offline for ${away(t - prev.seen)}.`).catch(e => console.error('alert:', e.message));
      if (full) { this.needFull = false; this.lastFull = t; } else if (t - this.lastFull > 3600) this.needFull = true;
      if (t - this.lastHist >= 300) { this.lastHist = t; this.history = this.history.filter(h => h[0] > t - 86400); this.history.push([t, live.size, +r.down.toFixed(2), +r.up.toFixed(2)]); }
      const pd = day(t); if (live.size > (this.peaks[pd] || 0)) this.peaks[pd] = live.size;
      if (t - this.lastFlush > 3600) await this.flush();
      const out = [...this.commands.values()].filter(c => c.verb !== 'ext' || r.v >= 3).slice(0, 40).map(c => `C|${c.id}|${c.verb}|${c.code}|${c.profile || ''}${c.verb === 'ext' ? `|${unixToRouterMin(c.exp)}|${this.vouchers.get(c.code)?.mac || ''}` : ''}\n`);
      if (this.needFull) out.push('FULL\n');
      return out.join('') || 'OK\n';
    });
  }
  sales() { return [...this.vouchers.values()].filter(v => v.sold_at && v.price > 0 && !(v.status === 'removed' && !v.started_at)).concat([...this.renewals.values()].filter(r => !r.undone_at && r.price > 0).map(r => ({ renewal: true, code: r.code, profile: r.profile, price: r.price, agent_id: r.agent_id, commission: r.commission, sold_at: r.created_at }))); }
  summary() {
    const t = now(), today = day(t), month = today.slice(0, 7), sales = this.sales(), by = {}, sum = f => sales.filter(f).reduce((a, v) => a + v.price, 0);
    for (let i = 29; i >= 0; i--) by[day(t - i * 86400)] = { amount: 0, count: 0 };
    for (const v of sales) { const d = by[day(v.sold_at)]; if (d) { d.amount += v.price; d.count++; } }
    const all = [...this.vouchers.values()], stock = all.filter(v => v.status === 'new' && !v.sold_at), week = Object.keys(by).slice(-7);
    const batches = [...this.batches.values()].map(b => { const vs = all.filter(v => v.batch_id === b.id), s = vs.filter(v => sales.includes(v));
      return { ...b, agent: this.agents.get(b.agent_id)?.name || '', left: vs.filter(v => v.status === 'new' && !v.sold_at).length, waiting: vs.filter(v => v.status === 'new' && !v.on_router).length, sold: s.length, income: s.reduce((a, v) => a + v.price, 0) }; }).sort((a, b) => b.id - a.id);
    return {
      now: t, settings: this.settings, packages: [...this.packages.values()].sort((a, b) => a.days - b.days).map(p => ({ ...p, left: stock.filter(v => v.profile === p.profile).length, sold: sales.filter(v => v.profile === p.profile).length, income: sum(v => v.profile === p.profile) })),
      router: this.router && { ...this.router, connected: this.live && t - this.router.seen < 150, waiting: !this.live && t - this.boot < 90 }, pending: this.commands.size,
      online: this.online.map(o => { const v = this.vouchers.get(o.code); return { ...o, profile: v?.profile, expires_at: v?.expires_at, used: Math.max(o.in + o.out, (v?.bytes_in || 0) + (v?.bytes_out || 0)) }; }),
      money: { today: sum(v => day(v.sold_at) === today), week: sum(v => week.includes(day(v.sold_at))), month: sum(v => day(v.sold_at).startsWith(month)), total: sum(() => true), stock: stock.reduce((a, v) => a + v.price, 0) },
      counts: { stock: stock.length, sold: all.filter(v => v.status === 'new' && v.sold_at).length, active: all.filter(v => v.status === 'active').length, expired: all.filter(v => v.status === 'expired').length, removed: all.filter(v => v.status === 'removed').length },
      activity: this.activity(),
      agents: this.agentStats(), phones: this.push.subs.length, copied: this.copied, users: this.userList(), events: this.events.slice(0, 60),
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
    for (const r of this.renewals.values()) if (!r.undone_at) e.push({ code: r.code, profile: r.profile, price: r.price, t: r.created_at, type: 'renewed' });
    for (const b of this.batches.values()) e.push({ t: b.created_at, type: 'batch', id: b.id, qty: b.qty, profile: b.profile });
    return e.filter(x => x.t <= t).sort((a, b) => b.t - a.t).slice(0, 9);
  }
  list({ q = '', status = '', batch = '', profile = '', page = 1 }) {
    const st = v => v.status === 'new' ? (v.sold_at ? 'sold' : 'new') : v.status, live = new Set(this.online.map(o => o.code));
    const base = [...this.vouchers.values()].filter(v => (!q || v.code.includes(q) || (v.mac || '').toLowerCase().includes(q.toLowerCase())) && (!batch || v.batch_id === +batch)), isP = v => !profile || v.profile === profile, isS = v => !status ? v.status !== 'removed' || !!q : status === 'online' ? live.has(v.code) : st(v) === status;
    const n = { package: { '': 0 }, status: { '': 0, online: 0 } }, add = (o, k) => o[k] = (o[k] || 0) + 1; // each count keeps the other filters
    for (const v of base) { if (isS(v)) { add(n.package, ''); add(n.package, v.profile); } if (isP(v)) { if (v.status !== 'removed' || q) add(n.status, ''); add(n.status, st(v)); if (live.has(v.code)) add(n.status, 'online'); } }
    const r = base.filter(v => isP(v) && isS(v))
      .sort((a, b) => (b.started_at || b.sold_at || b.created_at) - (a.started_at || a.sold_at || a.created_at) || (a.code < b.code ? -1 : 1));
    return { n, worth: r.reduce((a, v) => a + v.price, 0), total: r.length, pages: Math.max(1, Math.ceil(r.length / 50)), rows: r.slice((page - 1) * 50, page * 50).map(v => { const l = this.lastRenewal(v.code), e = this.ends(v); return { ...v, state: st(v), online: live.has(v.code), ends: e, waiting: e !== v.expires_at, undo: !!l && l.until > now() }; }) };
  }
}
Object.assign(Store.prototype, People.methods);
module.exports = { Store, now, day };
