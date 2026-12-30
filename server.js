const express = require('express'), crypto = require('crypto'), path = require('path'), { Pool } = require('pg');
const { Store, now, day } = require('./lib/store'), pdf = require('./lib/pdf'), { rsc } = require('./lib/router');
const { DATABASE_URL, ADMIN_PASSWORD, SESSION_SECRET, ROUTER_TOKEN, PORT = 3000 } = process.env;
for (const [k, v] of Object.entries({ DATABASE_URL, ADMIN_PASSWORD, SESSION_SECRET, ROUTER_TOKEN })) if (!v) { console.error(`Missing setting: ${k}`); process.exit(1); }
if (ADMIN_PASSWORD.length < 8) { console.error('ADMIN_PASSWORD must have at least 8 characters'); process.exit(1); }
const pool = new Pool({ connectionString: DATABASE_URL, max: 4, idleTimeoutMillis: 10000, connectionTimeoutMillis: 20000 });
pool.on('error', e => console.error('database connection dropped:', e.message));
const qr = require('./lib/qr'), page = require('./lib/page');
const store = new Store(pool), app = express(), prod = !!process.env.RENDER;
app.set('trust proxy', 1); app.disable('x-powered-by');
const same = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());
const sign = s => crypto.createHmac('sha256', SESSION_SECRET + ADMIN_PASSWORD).update(s).digest('base64url'); // changing the password signs everyone out
const isAdmin = req => { const m = /(?:^|; )hs=(\d+)\.([\w-]+)/.exec(req.headers.cookie || ''); return !!m && +m[1] > now() && same(m[2], sign(m[1])); };
// Everyone except the admin has their own login. This cookie names the person; switching a login off ends it at once.
const person = req => { const m = /(?:^|; )hu=(\d+)\.(\d+)\.(\d+)\.([\w-]+)/.exec(req.headers.cookie || ''); if (!m || +m[3] <= now() || !same(m[4], sign(`u.${m[1]}.${m[2]}.${m[3]}`))) return null; const u = store.users.get(+m[1]); return u && u.active && u.pass && u.epoch === +m[2] ? u : null; };
const role = r => (req, res, next) => { req.user = person(req); return req.user?.role === r ? next() : res.status(401).json({ error: 'Please sign in' }); };
const cookieOpt = { httpOnly: true, sameSite: 'strict', secure: prod, maxAge: 30 * 864e5 };
const enter = (res, u) => { const e = now() + 30 * 86400, k = `${u.id}.${u.epoch}.${e}`; res.clearCookie('hs').cookie('hu', `${k}.${sign('u.' + k)}`, cookieOpt); };
const log = (req, what) => store.log(req.user?.name || 'Admin', what);
const isRouter = req => same(req.headers.authorization || '', 'Bearer ' + ROUTER_TOKEN);
const auth = (req, res, next) => isAdmin(req) ? next() : res.status(401).json({ error: 'Please sign in' });
const wrap = f => async (req, res) => { try { await f(req, res); } catch (e) { console.error(e.message); if (!res.headersSent) res.status(400).json({ error: e.message }); } };
app.use((req, res, next) => { res.set({ 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'" }); next(); });
app.get('/healthz', (q, r) => r.send('ok'));

// Router
app.post('/api/router', (req, res, next) => isRouter(req) ? next() : res.status(401).send('NO\n'), express.text({ type: () => true, limit: '80kb' }), async (req, res) => {
  try { res.type('text/plain').send(await store.report(req.body || '')); } catch (e) { console.error('router report:', e.message); res.status(500).send('ERR\n'); }
});
app.get('/router.rsc', (req, res) => isRouter(req) ? res.type('text/plain').send(rsc(`https://${req.get('host')}`, ROUTER_TOKEN)) : res.status(401).send('NO\n'));

// Sign in
const fails = new Map();
app.get('/api/backup.json', wrap(async (req, res) => {
  const router = isRouter(req); if (!router && !isAdmin(req)) return res.status(401).json({ error: 'Please sign in' });
  res.attachment(`hotspot-backup-${day(now())}.json`).json(store.backup()); if (router) await store.copiedToRouter();
}));
app.post('/api/restore', auth, express.json({ limit: '15mb' }), wrap(async (req, res) => { await store.restore(req.body).catch(e => { throw e.code ? new Error('This backup file is damaged. Nothing was changed.') : e; }); res.json({ ok: true }); }));
app.use('/api', express.json({ limit: '20kb' }));
const tries = k => { let f = fails.get(k); if (!f || now() - f.t > 900) { f = { n: 0, t: now() }; if (fails.size > 5000) fails.clear(); fails.set(k, f); } return f; };
app.post('/api/login', wrap(async (req, res) => {
  const name = String(req.body?.username || '').trim().toLowerCase(), admin = !name || name === 'admin', F = [tries('ip ' + req.ip), ...(admin ? [] : [tries('user ' + name.slice(0, 40))])];
  if (F.some(f => f.n >= 8)) return res.status(429).json({ error: 'Too many attempts. Wait 15 minutes.' });
  F.forEach(f => f.n++); const u = admin ? null : await store.signIn(name, req.body?.password || '');
  if (admin ? !same(req.body?.password || '', ADMIN_PASSWORD) : !u) return res.status(401).json({ error: admin ? 'Wrong password' : 'Wrong username or password' });
  F.forEach(f => f.n = 0);
  if (u) { enter(res, u); await store.log(u.name, 'signed in'); return res.json({ ok: true }); }
  const e = String(now() + 30 * 86400); res.clearCookie('hu').cookie('hs', `${e}.${sign(e)}`, cookieOpt).json({ ok: true });
}));
app.post('/api/logout', (q, r) => r.clearCookie('hs').clearCookie('hu').json({ ok: true }));
app.get('/api/session', (req, res) => { if (isAdmin(req)) return res.json({ role: 'admin' }); const u = person(req); return u ? res.json({ role: u.role, name: u.name }) : res.status(401).json({ error: 'Please sign in' }); });
app.post('/api/invite', wrap(async (req, res) => { const f = tries('ip ' + req.ip); if (f.n >= 8) return res.status(429).json({ error: 'Too many attempts. Wait 15 minutes.' });
  const u = store.invited(req.body?.token); if (!u) { f.n++; throw new Error('This link was already used or is too old. Ask the admin for a new one.'); }
  if (req.body.password === undefined) return res.json({ name: u.name, username: u.username }); const j = await store.join(req.body.token, req.body.password); enter(res, j); await store.log(j.name, 'chose a password and signed in'); res.json({ ok: true }); }));

// Seller: sees only the packages, their own sales and the codes they sold
const seller = role('seller'), keyOk = k => { if (!/^[\w-]{8,40}$/.test(k || '')) throw new Error('Reload the page and try again'); return k; }, pkName = p => ({ '1-day': '1 day', '2-days': '2 days', '7-days': '1 week', '30-days': '1 month' })[p] || p;
const looks = new Map(), unlocks = new Map();
app.get('/api/seller/state', seller, wrap(async (req, res) => res.json(store.sellerState(req.user))));
app.post('/api/seller/sell', seller, wrap(async (req, res) => { const [v, fresh] = await store.sell(req.user, String(req.body?.profile), keyOk(req.body?.key)); if (fresh) await log(req, `sold ${v.code}, ${pkName(v.profile)}, Tsh ${v.price.toLocaleString('en-US')}`); res.json(store.brief(v, req.user)); }));
app.get('/api/seller/find/:code', seller, wrap(async (req, res) => { const t = now(), l = (looks.get(req.user.id) || []).filter(x => t - x < 300); if (l.length >= 40) throw new Error('Too many searches. Wait 5 minutes.'); looks.set(req.user.id, [...l, t]); res.json(store.findFor(req.user, req.params.code)); }));
app.post('/api/seller/renew', seller, wrap(async (req, res) => { const { code, profile, key } = req.body || {}, a = store.myAgent(req.user), p = store.packages.get(profile); if (!p) throw new Error('Unknown package'); store.findFor(req.user, String(code));
  let fresh = false; const until = await store.renew(String(code), { profile, price: p.price, agentId: a.id, key: keyOk(key), limit: true, fresh: () => fresh = true }); if (fresh) await log(req, `added days to ${code}, ${pkName(profile)}, Tsh ${p.price.toLocaleString('en-US')}`); res.json({ until }); }));
app.post('/api/seller/unlock', seller, wrap(async (req, res) => { const code = String(req.body?.code), v = store.vouchers.get(code), k = code + day(now()); if (!store.ownSale(req.user, v)) throw new Error('Only the admin can unlock this one, because you did not sell it'); if ((unlocks.get(k) || 0) >= 2) throw new Error('This voucher was already unlocked twice today. Ask the admin.');
  await store.action(code, 'unlock'); if (unlocks.size > 2000) unlocks.clear(); unlocks.set(k, (unlocks.get(k) || 0) + 1); await log(req, `unlocked ${code} for a new phone`); res.json({ ok: true }); }));
app.get('/api/seller/qr/:code.svg', seller, (req, res) => store.ownSale(req.user, store.vouchers.get(req.params.code)) ? res.type('image/svg+xml').send(qr.svg(qr.link(req.params.code))) : res.sendStatus(404));

// View only: totals
app.get('/api/viewer/state', role('viewer'), wrap(async (req, res) => res.json(store.viewerState(req.user))));

// Logins, admin only
app.post('/api/users', auth, wrap(async (req, res) => { const b = req.body || {}, username = String(b.username || '').trim().toLowerCase(), name = String(b.name || '').trim(), kind = b.role;
  if (!name || name.length > 40) throw new Error('Enter the name of the person'); if (!/^[a-z0-9._-]{3,20}$/.test(username)) throw new Error('Username: 3 to 20 small letters or numbers, no spaces'); if (!['seller', 'viewer'].includes(kind)) throw new Error('Choose what this person may do');
  const token = await store.addUser({ username, name, role: kind, agentId: Number(b.agent) || null, money: b.money === true || b.money === 'on' || b.money === 'yes' }); await log(req, `made a login for ${name}`); res.json({ token }); }));
app.post('/api/users/:id/invite', auth, wrap(async (req, res) => { const token = await store.newInvite(+req.params.id); await log(req, `made a new sign-in link for ${store.users.get(+req.params.id).name}`); res.json({ token }); }));
app.put('/api/users/:id', auth, wrap(async (req, res) => { const b = req.body || {}, u = await store.changeUser(+req.params.id, 'active' in b ? { active: b.active === true } : { money: b.money === true }); await log(req, 'active' in b ? `switched ${u.name}'s login ${u.active ? 'on' : 'off'}` : `${u.money ? 'showed' : 'hid'} money for ${u.name}`); res.json({ ok: true }); }));

// Dashboard
app.get('/api/state', auth, (q, r) => r.json(store.summary()));
app.get('/api/vouchers', auth, (req, res) => { const { q, status, batch, profile, page } = req.query; res.json(store.list({ q: String(q || '').trim(), status: String(status || ''), batch: String(batch || ''), profile: String(profile || ''), page: Math.max(1, parseInt(page) || 1) })); });
app.post('/api/batches', auth, wrap(async (req, res) => {
  const qty = Number(req.body?.qty), note = String(req.body?.note || '').trim().slice(0, 60);
  if (!Number.isInteger(qty) || qty < 1 || qty > 200) throw new Error('Choose between 1 and 200 vouchers');
  if ([...store.vouchers.values()].filter(v => v.status === 'new').length + qty > 1500) throw new Error('Too many unused vouchers. Sell or remove some first.');
  const id = await store.createBatch(String(req.body.profile), qty, note, Number(req.body.agent) || null); await log(req, `made batch ${id}: ${qty} x ${pkName(req.body.profile)}`); res.json({ id });
}));
app.put('/api/batches/:id', auth, wrap(async (req, res) => { await store.moveBatch(+req.params.id, Number(req.body?.agent) || null); res.json({ ok: true }); }));
const agent = b => {
  const name = String(b?.name || '').trim(), phone = String(b?.phone || '').trim(), commission = Number(b?.commission || 0);
  if (!name || name.length > 40) throw new Error("Enter the agent's name (40 letters at most)"); if (!/^[+\d\s-]{0,20}$/.test(phone)) throw new Error('Check the phone number');
  if (!Number.isInteger(commission) || commission < 0 || commission > 90) throw new Error('Commission is a whole number from 0 to 90');
  const max_owe = Number(b?.max_owe || 0); if (!Number.isInteger(max_owe) || max_owe < 0 || max_owe > 1e8) throw new Error('Check the limit'); return { name, phone, commission, max_owe: max_owe || null };
};
app.post('/api/agents', auth, wrap(async (req, res) => res.json({ id: await store.saveAgent(null, agent(req.body)) })));
app.put('/api/agents/:id', auth, wrap(async (req, res) => { await store.saveAgent(+req.params.id, agent(req.body)); res.json({ ok: true }); }));
app.delete('/api/agents/:id', auth, wrap(async (req, res) => { await store.removeAgent(+req.params.id); res.json({ ok: true }); }));
app.post('/api/agents/:id/payments', auth, wrap(async (req, res) => { const n = Number(req.body?.amount); if (!Number.isInteger(n) || n < 1 || n > 1e8) throw new Error('Enter the amount received'); await store.pay(+req.params.id, n); await log(req, `recorded Tsh ${n.toLocaleString('en-US')} from ${store.agents.get(+req.params.id).name}`); res.json({ ok: true }); }));
app.delete('/api/payments/:id', auth, wrap(async (req, res) => { await store.unpay(+req.params.id); await log(req, 'deleted a payment'); res.json({ ok: true }); }));
app.get('/api/push', auth, wrap(async (q, res) => res.json({ key: await store.pushKey() })));
app.post('/api/push', auth, wrap(async (req, res) => { await store.subscribe(req.body); res.json({ ok: true }); }));
app.post('/api/push/off', auth, wrap(async (req, res) => { await store.unsubscribe([String(req.body?.endpoint)]); res.json({ ok: true }); }));
app.post('/api/push/test', auth, wrap(async (q, res) => { const r = await store.notify('Test alert', 'Alerts work. You will get one like this if the hotspot goes offline.'); if (!r.sent) throw new Error('The test did not go out. Turn alerts off and on again on your phone.'); res.json({ sent: r.sent }); }));
app.get('/api/qr.svg', auth, (q, res) => res.type('image/svg+xml').send(qr.svg(qr.link('12345678'))));
app.post('/api/vouchers/:code/renew', auth, wrap(async (req, res) => {
  const { profile, amount, agent, key } = req.body || {}, price = Number(amount); if (amount === '' || !Number.isInteger(price) || price < 0 || price > 1e7) throw new Error('Enter the amount received');
  let fresh = false; const until = await store.renew(req.params.code, { profile: String(profile), price, agentId: Number(agent) || null, key: keyOk(key), fresh: () => fresh = true }); if (fresh) await log(req, `added days to ${req.params.code}, ${pkName(profile)}, Tsh ${price.toLocaleString('en-US')}`); res.json({ until });
}));
app.post('/api/vouchers/:code/undo-renew', auth, wrap(async (req, res) => { const until = await store.undoRenewal(req.params.code); await log(req, `undid the last renewal of ${req.params.code}`); res.json({ until }); }));
app.post('/api/vouchers/:code/:act', auth, wrap(async (req, res) => { await store.action(req.params.code, req.params.act); await log(req, `${{ sold: 'marked sold:', unsold: 'marked not sold:', kick: 'disconnected', unlock: 'unlocked', remove: 'removed' }[req.params.act] || req.params.act} ${req.params.code}`); res.json({ ok: true }); }));
app.put('/api/packages/:p', auth, wrap(async (req, res) => { const n = Number(req.body?.price); if (!Number.isInteger(n) || n < 0 || n > 1e7) throw new Error('Enter a valid price'); await store.setPackage(req.params.p, n); await log(req, `set the price of ${pkName(req.params.p)} to Tsh ${n.toLocaleString('en-US')}`); res.json({ ok: true }); }));
app.put('/api/settings', auth, wrap(async (req, res) => {
  const s = {}; for (const k of ['wifi', 'support']) { const v = String(req.body?.[k] || '').trim(); if (!v || v.length > 32) throw new Error('Fill in both boxes (32 letters at most)'); s[k] = v; }
  await store.setSettings(s); res.json({ ok: true });
}));
const pick = id => { const b = store.batches.get(+id); return id === 'old' ? [...store.vouchers.values()].filter(v => !v.batch_id && v.price > 0) : b ? [...store.vouchers.values()].filter(v => v.batch_id === b.id) : null; };
app.get('/api/batches/:id/vouchers.pdf', auth, (req, res) => {
  const vs = pick(req.params.id)?.filter(v => v.status === 'new' && !v.sold_at); if (!vs?.length) return res.status(404).send('No unsold vouchers left in this batch.');
  store.printed(+req.params.id).catch(e => console.error('printed:', e.message)); // paper codes are never offered on the seller's phone
  res.type('pdf').attachment(`vouchers-batch-${req.params.id}.pdf`); pdf(vs, store.packages, store.settings, res);
});
const time = t => t ? new Date((t + 10800) * 1000).toISOString().slice(0, 16).replace('T', ' ') : '';
const csv = (res, name, head, rows) => res.type('text/csv').attachment(name).send('\ufeff' + [head, ...rows].map(r => r.map(c => { c = String(c ?? ''); if (/^[=+\-@]/.test(c)) c = "'" + c; return `"${c.replace(/"/g, '""')}"`; }).join(',')).join('\r\n'));
app.get('/api/batches/:id/vouchers.csv', auth, (req, res) => { const vs = pick(req.params.id); if (!vs) return res.sendStatus(404); store.printed(+req.params.id).catch(e => console.error('printed:', e.message));
  csv(res, `vouchers-batch-${req.params.id}.csv`, ['Code', 'Package', 'Price (TZS)', 'Status', 'Sold', 'Started', 'Ends'], vs.map(v => [v.code, v.profile, v.price, v.status === 'new' && v.sold_at ? 'sold' : v.status, time(v.sold_at), time(v.started_at), time(v.expires_at)])); });
app.get('/api/sales.csv', auth, (q, res) => csv(res, `sales-${day(now())}.csv`, ['Date', 'Code', 'Package', 'Amount (TZS)', 'Batch', 'Batch note', 'Agent', 'Agent commission (TZS)'], store.sales().sort((a, b) => b.sold_at - a.sold_at).map(v => [time(v.sold_at), v.code, v.profile, v.price, v.renewal ? 'renewal' : v.batch_id || 'old', store.batches.get(v.batch_id)?.note, store.agents.get((v.renewal ? v : store.batches.get(v.batch_id))?.agent_id)?.name, Math.round(v.price * ((v.renewal ? v : store.batches.get(v.batch_id))?.commission || 0) / 100)])));
app.get('/api/connect', auth, (req, res) => { const u = `https://${req.get('host')}/router.rsc`;
  res.json({ command: `/tool fetch url="${u}" http-header-field="Authorization: Bearer ${ROUTER_TOKEN}" check-certificate=yes-without-crl dst-path=router.rsc; /import router.rsc; /file remove router.rsc` }); });
app.get('/wifi', (req, res) => res.set('Cache-Control', 'public, max-age=300').type('html').send(page(store, req.query.lang === 'en')));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: 0 }));

(async () => {
  await store.init();
  const srv = app.listen(PORT, () => console.log('Hotspot dashboard running on port ' + PORT));
  if (process.env.RENDER_EXTERNAL_URL) store.contact = process.env.RENDER_EXTERNAL_URL;
  setInterval(() => store.watch().catch(e => console.error('watch:', e.message)), +process.env.WATCH_MS || 30000).unref();
  process.on('SIGTERM', async () => { srv.close(); await store.flush().catch(() => {}); process.exit(0); });
})().catch(e => { console.error('Could not start:', e.message); process.exit(1); });
