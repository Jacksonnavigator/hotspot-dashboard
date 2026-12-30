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
app.post('/api/login', (req, res) => {
  const f = fails.get(req.ip) || { n: 0, t: now() }; if (now() - f.t > 900) { f.n = 0; f.t = now(); }
  if (f.n >= 8) return res.status(429).json({ error: 'Too many attempts. Wait 15 minutes.' });
  if (!same(req.body?.password || '', ADMIN_PASSWORD)) { f.n++; fails.set(req.ip, f); return res.status(401).json({ error: 'Wrong password' }); }
  fails.delete(req.ip); const e = String(now() + 30 * 86400);
  res.cookie('hs', `${e}.${sign(e)}`, { httpOnly: true, sameSite: 'strict', secure: prod, maxAge: 30 * 864e5 }).json({ ok: true });
});
app.post('/api/logout', (q, r) => r.clearCookie('hs').json({ ok: true }));

// Dashboard
app.get('/api/state', auth, (q, r) => r.json(store.summary()));
app.get('/api/vouchers', auth, (req, res) => { const { q, status, batch, page } = req.query; res.json(store.list({ q: String(q || '').trim(), status: String(status || ''), batch: String(batch || ''), page: Math.max(1, parseInt(page) || 1) })); });
app.post('/api/batches', auth, wrap(async (req, res) => {
  const qty = Number(req.body?.qty), note = String(req.body?.note || '').trim().slice(0, 60);
  if (!Number.isInteger(qty) || qty < 1 || qty > 200) throw new Error('Choose between 1 and 200 vouchers');
  if ([...store.vouchers.values()].filter(v => v.status === 'new').length + qty > 1500) throw new Error('Too many unused vouchers. Sell or remove some first.');
  res.json({ id: await store.createBatch(String(req.body.profile), qty, note, Number(req.body.agent) || null) });
}));
app.put('/api/batches/:id', auth, wrap(async (req, res) => { await store.moveBatch(+req.params.id, Number(req.body?.agent) || null); res.json({ ok: true }); }));
const agent = b => {
  const name = String(b?.name || '').trim(), phone = String(b?.phone || '').trim(), commission = Number(b?.commission || 0);
  if (!name || name.length > 40) throw new Error("Enter the agent's name (40 letters at most)"); if (!/^[+\d\s-]{0,20}$/.test(phone)) throw new Error('Check the phone number');
  if (!Number.isInteger(commission) || commission < 0 || commission > 90) throw new Error('Commission is a whole number from 0 to 90'); return { name, phone, commission };
};
app.post('/api/agents', auth, wrap(async (req, res) => res.json({ id: await store.saveAgent(null, agent(req.body)) })));
app.put('/api/agents/:id', auth, wrap(async (req, res) => { await store.saveAgent(+req.params.id, agent(req.body)); res.json({ ok: true }); }));
app.delete('/api/agents/:id', auth, wrap(async (req, res) => { await store.removeAgent(+req.params.id); res.json({ ok: true }); }));
app.post('/api/agents/:id/payments', auth, wrap(async (req, res) => { const n = Number(req.body?.amount); if (!Number.isInteger(n) || n < 1 || n > 1e8) throw new Error('Enter the amount received'); await store.pay(+req.params.id, n); res.json({ ok: true }); }));
app.delete('/api/payments/:id', auth, wrap(async (req, res) => { await store.unpay(+req.params.id); res.json({ ok: true }); }));
app.get('/api/push', auth, wrap(async (q, res) => res.json({ key: await store.pushKey() })));
app.post('/api/push', auth, wrap(async (req, res) => { await store.subscribe(req.body); res.json({ ok: true }); }));
app.post('/api/push/off', auth, wrap(async (req, res) => { await store.unsubscribe([String(req.body?.endpoint)]); res.json({ ok: true }); }));
app.post('/api/push/test', auth, wrap(async (q, res) => { const r = await store.notify('Test alert', 'Alerts work. You will get one like this if the hotspot goes offline.'); if (!r.sent) throw new Error('The test did not go out. Turn alerts off and on again on your phone.'); res.json({ sent: r.sent }); }));
app.get('/api/qr.svg', auth, (q, res) => res.type('image/svg+xml').send(qr.svg(qr.link('12345678'))));
app.post('/api/vouchers/:code/renew', auth, wrap(async (req, res) => {
  const { profile, amount, agent, key } = req.body || {}, price = Number(amount); if (amount === '' || !Number.isInteger(price) || price < 0 || price > 1e7) throw new Error('Enter the amount received');
  if (!/^[\w-]{8,40}$/.test(key || '')) throw new Error('Reload the page and try again'); res.json({ until: await store.renew(req.params.code, { profile: String(profile), price, agentId: Number(agent) || null, key }) });
}));
app.post('/api/vouchers/:code/undo-renew', auth, wrap(async (req, res) => res.json({ until: await store.undoRenewal(req.params.code) })));
app.post('/api/vouchers/:code/:act', auth, wrap(async (req, res) => { await store.action(req.params.code, req.params.act); res.json({ ok: true }); }));
app.put('/api/packages/:p', auth, wrap(async (req, res) => { const n = Number(req.body?.price); if (!Number.isInteger(n) || n < 0 || n > 1e7) throw new Error('Enter a valid price'); await store.setPackage(req.params.p, n); res.json({ ok: true }); }));
app.put('/api/settings', auth, wrap(async (req, res) => {
  const s = {}; for (const k of ['wifi', 'support']) { const v = String(req.body?.[k] || '').trim(); if (!v || v.length > 32) throw new Error('Fill in both boxes (32 letters at most)'); s[k] = v; }
  await store.setSettings(s); res.json({ ok: true });
}));
const pick = id => { const b = store.batches.get(+id); return id === 'old' ? [...store.vouchers.values()].filter(v => !v.batch_id && v.price > 0) : b ? [...store.vouchers.values()].filter(v => v.batch_id === b.id) : null; };
app.get('/api/batches/:id/vouchers.pdf', auth, (req, res) => {
  const vs = pick(req.params.id)?.filter(v => v.status === 'new' && !v.sold_at); if (!vs?.length) return res.status(404).send('No unsold vouchers left in this batch.');
  res.type('pdf').attachment(`vouchers-batch-${req.params.id}.pdf`); pdf(vs, store.packages, store.settings, res);
});
const time = t => t ? new Date((t + 10800) * 1000).toISOString().slice(0, 16).replace('T', ' ') : '';
const csv = (res, name, head, rows) => res.type('text/csv').attachment(name).send('\ufeff' + [head, ...rows].map(r => r.map(c => { c = String(c ?? ''); if (/^[=+\-@]/.test(c)) c = "'" + c; return `"${c.replace(/"/g, '""')}"`; }).join(',')).join('\r\n'));
app.get('/api/batches/:id/vouchers.csv', auth, (req, res) => { const vs = pick(req.params.id); if (!vs) return res.sendStatus(404);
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
