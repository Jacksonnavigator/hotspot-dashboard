// Logins for sellers and view-only people, the seller's sales, and the history of who did what.
// The admin is not in this table: that password lives in Render.
const crypto = require('crypto'), { promisify } = require('util'), scrypt = promisify(crypto.scrypt);
const now = () => Math.floor(Date.now() / 1000), sha = s => crypto.createHash('sha256').update(String(s)).digest('hex'), TZ = 10800, day = t => new Date((t + TZ) * 1000).toISOString().slice(0, 10);
const hash = async p => { const s = crypto.randomBytes(16); return s.toString('hex') + ':' + (await scrypt(p, s, 32)).toString('hex'); };
const DUMMY = 'a'.repeat(32) + ':' + 'b'.repeat(64);
const check = async (p, h) => { const [s, k] = (h || DUMMY).split(':'), x = await scrypt(String(p), Buffer.from(s, 'hex'), 32); return crypto.timingSafeEqual(x, Buffer.from(k, 'hex')) && !!h; };

exports.SQL = `
  alter table agents add column if not exists max_owe int;
  alter table batches add column if not exists printed_at bigint;
  alter table vouchers add column if not exists sold_by int;
  alter table vouchers add column if not exists sale_key text;
  create table if not exists users(id serial primary key, username text not null unique, name text not null, role text not null, agent_id int, money boolean not null default true, active boolean not null default true,
    pass text, epoch int not null default 1, invite text, invite_until bigint, created_at bigint not null, last_at bigint);
  create table if not exists events(id serial primary key, t bigint not null, who text not null, what text not null);`;

exports.methods = {
  async initPeople() {
    this.users = new Map(); const n = v => v == null ? null : Number(v);
    for (const u of (await this.db.query('select * from users order by id')).rows) this.users.set(u.id, { ...u, invite_until: n(u.invite_until), created_at: n(u.created_at), last_at: n(u.last_at) });
    this.events = (await this.db.query('select * from events order by id desc limit 200')).rows.map(e => ({ t: Number(e.t), who: e.who, what: e.what }));
  },
  async log(who, what) { const t = now(); this.events.unshift({ t, who, what }); this.events.length = Math.min(this.events.length, 200); await this.db.query('insert into events(t,who,what) values($1,$2,$3)', [t, who, what]).catch(e => console.error('history:', e.message)); },

  // Logins
  userList() { return [...this.users.values()].map(u => ({ id: u.id, username: u.username, name: u.name, role: u.role, agent: this.agents.get(u.agent_id)?.name || '', money: u.money, active: u.active, ready: !!u.pass, invited: !!u.invite && u.invite_until > now(), last_at: u.last_at })); },
  async setUser(id, f) { const u = { ...this.users.get(id), ...f }; await this.db.query('update users set pass=$1,epoch=$2,invite=$3,invite_until=$4,active=$5,money=$6,last_at=$7 where id=$8', [u.pass, u.epoch, u.invite, u.invite_until, u.active, u.money, u.last_at, id]); this.users.set(id, u); return u; },
  addUser({ username, name, role, agentId, money }) {
    return this.lock(async () => {
      if (role === 'seller' && !this.agents.get(agentId)?.active) throw new Error('Choose which agent this seller is');
      if (username === 'admin' || [...this.users.values()].some(u => u.username === username)) throw new Error('This username is taken. Try another one.');
      const u = (await this.db.query('insert into users(username,name,role,agent_id,money,created_at) values($1,$2,$3,$4,$5,$6) returning *', [username, name, role, role === 'seller' ? agentId : null, !!money, now()])).rows[0];
      this.users.set(u.id, { ...u, created_at: Number(u.created_at) }); return this.makeInvite(u.id);
    });
  },
  // A one-time link. The person chooses the password, so nobody else ever knows it. An old password stops working.
  async makeInvite(id) { const t = crypto.randomBytes(24).toString('base64url'), u = this.users.get(id); await this.setUser(id, { invite: sha(t), invite_until: now() + 3 * 86400, pass: null, epoch: u.epoch + 1, active: true }); return t; },
  newInvite(id) { return this.lock(async () => { if (!this.users.has(id)) throw new Error('Login not found'); return this.makeInvite(id); }); },
  changeUser(id, f) { return this.lock(async () => { const u = this.users.get(id); if (!u) throw new Error('Login not found'); return this.setUser(id, 'active' in f ? { active: !!f.active, epoch: u.epoch + 1 } : { money: !!f.money }); }); },
  invited(token) { const h = sha(token); return [...this.users.values()].find(u => u.invite === h && u.invite_until > now() && u.active); },
  async join(token, password) {
    if (typeof password !== 'string' || password.length < 8 || password.length > 100) throw new Error('Use at least 8 characters'); const pass = await hash(password);
    return this.lock(async () => { const u = this.invited(token); if (!u) throw new Error('This link was already used or is too old. Ask the admin for a new one.'); return this.setUser(u.id, { pass, invite: null, invite_until: null, epoch: u.epoch + 1, last_at: now() }); });
  },
  async signIn(username, password) {
    const u = [...this.users.values()].find(u => u.username === username), ok = await check(password, u?.pass); if (!ok || !u.active) return null;
    return this.lock(async () => { const v = this.users.get(u.id); return v.active && v.pass === u.pass ? this.setUser(u.id, { last_at: now() }) : null; });
  },

  // Selling
  myAgent(user) { const a = this.agents.get(user.agent_id); if (!a?.active) throw new Error('This login is not linked to an agent any more. Ask the admin.'); return a; },
  stockOf(agentId, profile) { return [...this.vouchers.values()].filter(v => { const b = this.batches.get(v.batch_id); return v.status === 'new' && !v.sold_at && v.on_router && v.profile === profile && b?.agent_id === agentId && !b.printed_at; }).sort((a, b) => a.batch_id - b.batch_id || (a.code < b.code ? -1 : 1)); },
  checkLimit(agent, price, commission) { if (!agent.max_owe) return; const owes = this.agentStats().find(a => a.id === agent.id).owes; if (owes + price - Math.round(price * commission / 100) > agent.max_owe) throw new Error(`This would pass your limit of Tsh ${agent.max_owe.toLocaleString('en-US')}. Pay the admin first.`); },
  sell(user, profile, key) {
    return this.lock(async () => {
      const a = this.myAgent(user), dup = [...this.vouchers.values()].find(v => v.sale_key === key && v.sold_by === user.id); if (dup) return [dup, false];
      const v = this.stockOf(a.id, profile)[0]; if (!v) throw new Error('None of this package left. Ask the admin for more vouchers.'); this.checkLimit(a, v.price, this.batches.get(v.batch_id).commission);
      const n = { ...v, sold_at: now(), sold_by: user.id, sale_key: key }; await this.save(n); this.vouchers.set(n.code, n); return [n, true];
    });
  },
  ownSale(user, v) { return !!v && !!v.sold_at && this.batches.get(v.batch_id)?.agent_id === user.agent_id; },
  brief(v, user) { const o = this.online.some(o => o.code === v.code); return { code: v.code, profile: v.profile, price: v.price, sold_at: v.sold_at, state: v.status === 'new' ? 'sold' : v.status, ends: this.ends(v), waiting: this.ends(v) !== v.expires_at, online: o, locked: !!v.mac, mine: this.ownSale(user, v) }; },
  findFor(user, code) { this.myAgent(user); const v = this.vouchers.get(code); if (!v || (!v.sold_at && v.status === 'new') || v.status === 'removed') throw new Error('No used or sold voucher has this number. Check it again.'); return this.brief(v, user); },
  sellerState(user) {
    const a = this.agentStats().find(x => x.id === this.myAgent(user).id), t = now(), today = day(t), mine = this.sales().filter(s => s.renewal ? s.agent_id === a.id : this.batches.get(s.batch_id)?.agent_id === a.id), td = mine.filter(s => day(s.sold_at) === today), r = this.router;
    return { now: t, name: user.name, settings: this.settings, connected: !!r && this.live && t - r.seen < 150, waiting: !this.live && t - this.boot < 90,
      packages: [...this.packages.values()].sort((x, y) => x.days - y.days).map(p => { const s = this.stockOf(a.id, p.profile); return { profile: p.profile, label: p.label, days: p.days, renew: p.price, price: s[0]?.price ?? p.price, left: s.length }; }),
      me: { owes: a.owes, limit: a.max_owe || 0, commission: a.commission, earned: a.earned, paid: a.paid, sold: a.sold, today: td.length, todayAmount: td.reduce((x, s) => x + s.price, 0) },
      sales: mine.sort((x, y) => y.sold_at - x.sold_at).slice(0, 40).map(s => ({ ...this.brief(this.vouchers.get(s.code), user), renewal: !!s.renewal, profile: s.profile, price: s.price, t: s.sold_at })) };
  },

  // View only: totals, never codes or phones
  viewerState(user) {
    const t = now(), sales = this.sales(), r = this.router, days = [], months = {}, money = user.money, P = [...this.packages.values()].sort((x, y) => x.days - y.days);
    const life = [...this.vouchers.values()].filter(v => v.started_at && v.expires_at && v.price > 0), using = (a, b) => life.filter(v => v.started_at < b && v.expires_at > a).length, at = d => Date.parse(d + 'T00:00:00Z') / 1000 - TZ;
    for (let i = 29; i >= 0; i--) { const d = day(t - i * 86400), s = sales.filter(v => day(v.sold_at) === d); days.push({ d, count: s.length, amount: money ? s.reduce((x, v) => x + v.price, 0) : null, people: using(at(d), at(d) + 86400), peak: this.peaks[d] || 0 }); }
    for (const v of sales) { const m = day(v.sold_at).slice(0, 7); (months[m] ||= []).push(v); } months[day(t).slice(0, 7)] ||= [];
    const report = Object.keys(months).sort().reverse().slice(0, 12).map(m => { const s = months[m], [y, mo] = m.split('-').map(Number), last = new Date(Date.UTC(y, mo, 0)).getUTCDate(), sum = x => money ? x.reduce((a, v) => a + v.price, 0) : null, inDays = (a, b) => s.filter(v => { const d = +day(v.sold_at).slice(8); return d >= a && d <= b; });
      return { m, count: s.length, amount: sum(s), people: using(at(m + '-01'), at(m + '-01') + last * 86400), peak: Math.max(0, ...Object.entries(this.peaks).filter(([d]) => d.startsWith(m)).map(([, n]) => n)),
        weeks: [[1, 7], [8, 14], [15, 21], [22, last]].map(([a, b]) => ({ from: a, to: b, count: inDays(a, b).length, amount: sum(inDays(a, b)) })), packages: P.map(p => { const x = s.filter(v => v.profile === p.profile); return { profile: p.profile, count: x.length, amount: sum(x) }; }) }; });
    return { now: t, name: user.name, settings: this.settings, money, online: this.live && r && t - r.seen < 150 ? this.online.length : null, seen: r?.seen || null, connected: !!r && this.live && t - r.seen < 150, waiting: !this.live && t - this.boot < 90, daily: days, report };
  },
};
