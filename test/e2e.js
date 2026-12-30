// Runs the real server against a real Postgres database, with a simulated router speaking the same language as the MikroTik.
const { spawn } = require('child_process'), assert = require('assert'), { Pool } = require('pg');
const DB = process.env.TEST_DB, PORT = 3987, U = `http://127.0.0.1:${PORT}`, env = { ...process.env, DATABASE_URL: DB, ADMIN_PASSWORD: 'test-password', SESSION_SECRET: 's', ROUTER_TOKEN: 'tok', PORT };
// a fake phone: a push service that decrypts what it gets, like a real browser does
const fs = require('fs'), https = require('https'), crypto = require('crypto'), ece = require('http_ece'), { execFileSync } = require('child_process'), os = require('os');
const dir = fs.mkdtempSync(os.tmpdir() + '/hs-'); execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', dir + '/k', '-out', dir + '/c', '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'], { stdio: 'ignore' });
Object.assign(env, { NODE_EXTRA_CA_CERTS: dir + '/c', OFFLINE_SECONDS: '4', WATCH_MS: '300' });
const ph = crypto.createECDH('prime256v1'), secret = crypto.randomBytes(16), got = []; ph.generateKeys(); let pushStatus = 201;
const phones = https.createServer({ key: fs.readFileSync(dir + '/k'), cert: fs.readFileSync(dir + '/c') }, (q, a) => { const b = []; q.on('data', d => b.push(d)).on('end', () => { if (pushStatus === 201) got.push(JSON.parse(ece.decrypt(Buffer.concat(b), { version: 'aes128gcm', privateKey: ph, authSecret: secret.toString('base64url') }))); a.writeHead(pushStatus).end(); }); }).listen(3988);
const wait = ms => new Promise(r => setTimeout(r, ms)), min = u => Math.floor((u + 10800) / 60) + 1036035360, now = () => Math.floor(Date.now() / 1000);
let srv, cookie = '';
const start = async () => { srv = spawn('node', ['server.js'], { env, stdio: ['ignore', 'ignore', 'inherit'] }); for (let i = 0; i < 50; i++) { try { if ((await fetch(U + '/healthz')).ok) return; } catch {} await wait(100); } throw new Error('server did not start'); };
const stop = () => new Promise(r => { srv.on('exit', r); srv.kill('SIGTERM'); });
const api = async (p, m = 'GET', b) => { const r = await fetch(U + p, { method: m, headers: { cookie, ...(b ? { 'content-type': 'application/json' } : {}) }, body: b && JSON.stringify(b) }); if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0]; return { s: r.status, j: await r.json().catch(() => null) }; };
// the simulated MikroTik
const R = { users: new Map(), online: new Map(), acks: '', full: true, rx: 1e6 };
const poll = async (dropReply) => { for (let n = 0; n < 8; n++) {
  R.rx += 5e6; let b = `S|1|MikroTik|${min(now())}|1d02:03:04|7|80000000|134217728|${R.rx}|2000000|192.168.1.11/24|0\n`;
  for (const [c, o] of R.online) b += `A|${c}|10.5.50.9|${o.mac}|00:10:00|1000000|9000000\n`;
  for (const [c, u] of R.users) if (u.exp) b += `U|${c}|${u.p}|${u.mac || ''}|${min(u.exp)}|0|0|0\n`; else if (R.full) b += `N|${c}|${u.p}\n`;
  if (R.full) b += 'F\n'; b += R.acks;
  const r = await fetch(U + '/api/router', { method: 'POST', headers: { authorization: 'Bearer tok' }, body: b }), t = await r.text(); assert.equal(r.status, 200, t); if (dropReply) return; R.acks = ''; R.full = false; let go = false;
  for (const l of t.split('\n')) { if (l === 'FULL') { R.full = true; go = true; } if (l.startsWith('C|')) { const [, id, v, c, p] = l.split('|'); if (v === 'add') R.users.has(c) || R.users.set(c, { p }); if (v === 'del') { R.users.delete(c); R.online.delete(c); } if (v === 'kick') R.online.delete(c); if (v === 'unlock') { R.users.get(c).mac = ''; R.online.delete(c); } R.acks += `K|${id}\n`; go = true; } }
  if (!go) return; } };
const use = (c, mac, left) => { const u = R.users.get(c); u.exp = now() + left; u.mac = mac; R.online.set(c, { mac }); };
(async () => {
  const db = new Pool({ connectionString: DB }); await db.query('drop schema public cascade; create schema public');
  await start();
  assert.equal((await api('/api/state')).s, 401); assert.equal((await api('/api/login', 'POST', { password: 'wrong' })).s, 401);
  assert.equal((await fetch(U + '/api/router', { method: 'POST', body: 'x' })).status, 401); assert.equal((await fetch(U + '/router.rsc')).status, 401);
  assert.equal((await api('/api/login', 'POST', { password: 'test-password' })).s, 200);
  R.users.set('11112222', { p: '1-day' }).set('33334444', { p: '2-days' }).set('test2', { p: '1-day', exp: now() + 9000, mac: 'AA:AA:AA:AA:AA:AA' }); await poll();
  let s = (await api('/api/state')).j; assert.equal(s.counts.stock, 2); assert.equal(s.money.total, 0, 'test accounts are not income'); assert.ok(s.router.connected);
  assert.equal((await api('/api/batches', 'POST', { profile: '7-days', qty: 201 })).s, 400);
  const id = (await api('/api/batches', 'POST', { profile: '7-days', qty: 100, note: "Juma's <b>shop</b>" })).j.id;
  s = (await api('/api/state')).j; assert.equal(s.batches[0].waiting, 100); await poll(true); await poll(); // first reply lost on the way
  s = (await api('/api/state')).j; assert.equal(s.batches[0].waiting, 0); assert.equal(s.pending, 0); assert.equal(R.users.size, 103);
  const c = (await api(`/api/vouchers?batch=${id}`)).j.rows.map(v => v.code);
  assert.equal((await api(`/api/vouchers/${c[0]}/sold`, 'POST', {})).s, 200); assert.equal((await api(`/api/vouchers/${c[0]}/sold`, 'POST', {})).s, 400);
  use(c[0], 'BB:BB:BB:BB:BB:BB', 7 * 86400 - 60); use(c[1], 'CC:CC:CC:CC:CC:CC', 7 * 86400 - 60); use('11112222', 'DD:DD:DD:DD:DD:DD', 86300); await poll();
  s = (await api('/api/state')).j; assert.equal(s.money.total, 7500, 'sold then used counts once'); assert.equal(s.money.today, 7500); assert.equal(s.online.length, 3);
  await api('/api/packages/7-days', 'PUT', { price: 4000 }); assert.equal((await api('/api/state')).j.money.total, 7500, 'price change leaves old sales alone');
  await api(`/api/vouchers/${c[1]}/unlock`, 'POST', {}); await poll(); assert.equal(R.users.get(c[1]).mac, ''); 
  await api(`/api/vouchers/${c[0]}/kick`, 'POST', {}); await poll(); assert.ok(!R.online.has(c[0]));
  await api(`/api/vouchers/${c[2]}/remove`, 'POST', {}); await poll(); assert.ok(!R.users.has(c[2])); assert.equal((await api(`/api/vouchers?q=${c[2]}`)).j.rows[0].status, 'removed');
  await stop(); await start(); // restart: nothing may be lost
  s = (await api('/api/state')).j; assert.equal(s.money.total, 7500); assert.equal(s.batches[0].left, 97); await poll();
  R.users.get('11112222').exp = now() + 30; await poll(); R.users.delete('11112222'); R.online.delete('11112222'); await poll();
  assert.equal((await api('/api/vouchers?q=11112222')).j.rows[0].status, 'expired'); assert.equal((await api('/api/state')).j.money.total, 7500, 'finished vouchers stay in the income');
  const writes = async () => (await db.query('select sum(n_tup_ins+n_tup_upd)::int n from pg_stat_user_tables')).rows[0].n; await wait(1200); const w = await writes(); await poll(); await poll(); await wait(1200); assert.equal(await writes(), w, 'quiet reports do not touch the database');
  for (const p of [`/api/batches/${id}/vouchers.pdf`, `/api/batches/${id}/vouchers.csv`, '/api/sales.csv']) { const r = await fetch(U + p, { headers: { cookie } }); assert.equal(r.status, 200); const b = Buffer.from(await r.arrayBuffer()); assert.ok(b.length > 100); if (process.env.OUT) require('fs').writeFileSync(process.env.OUT + '/' + p.split('/').pop(), b); }
  // agents: commission, payments, moving batches
  await api('/api/packages/7-days', 'PUT', { price: 3500 });
  assert.equal((await api('/api/agents', 'POST', { name: '' })).s, 400); assert.equal((await api('/api/agents', 'POST', { name: 'X', commission: 95 })).s, 400);
  const ag = (await api('/api/agents', 'POST', { name: 'Duka la Juma', phone: '0700 000 000', commission: '10' })).j.id; assert.equal((await api('/api/agents', 'POST', { name: 'duka la juma' })).s, 400);
  const ab = (await api('/api/batches', 'POST', { profile: '7-days', qty: 5, agent: String(ag) })).j.id; assert.equal((await api('/api/batches', 'POST', { profile: '7-days', qty: 5, agent: 999 })).s, 400); await poll();
  const ac = (await api(`/api/vouchers?batch=${ab}`)).j.rows.map(v => v.code), A = async () => (await api('/api/state')).j.agents.find(a => a.id === ag);
  assert.equal((await A()).owes, 0); await api('/api/agents/' + ag, 'PUT', { name: 'Duka la Juma', phone: '', commission: 20 }); // old batch keeps 10%
  use(ac[0], 'EE:EE:EE:EE:EE:EE', 7 * 86400 - 60); use(ac[1], 'FF:FF:FF:FF:FF:FF', 7 * 86400 - 60); await poll();
  let a = await A(); assert.deepEqual([a.sold, a.left, a.sales, a.earned, a.owes], [2, 3, 7000, 700, 6300]);
  assert.equal((await api(`/api/agents/${ag}/payments`, 'POST', { amount: 0 })).s, 400); await api(`/api/agents/${ag}/payments`, 'POST', { amount: '6000' }); a = await A(); assert.equal(a.owes, 300);
  assert.equal((await api('/api/batches/' + ab, 'PUT', { agent: '' })).s, 400, 'a batch with sales stays'); assert.equal((await api('/api/agents/' + ag, 'DELETE')).s, 400);
  const mb = (await api('/api/batches', 'POST', { profile: '1-day', qty: 2 })).j.id; await api('/api/batches/' + mb, 'PUT', { agent: String(ag) }); assert.equal((await A()).left, 5); await api('/api/batches/' + mb, 'PUT', { agent: '' }); assert.equal((await A()).left, 3);
  await api('/api/payments/' + a.payments[0].id, 'DELETE'); assert.equal((await A()).owes, 6300); await api(`/api/agents/${ag}/payments`, 'POST', { amount: 6300 }); await stop(); await start(); assert.equal((await A()).owes, 0, 'survives a restart');
  for (const c of ac.slice(2)) await api(`/api/vouchers/${c}/remove`, 'POST', {}); assert.equal((await api('/api/agents/' + ag, 'DELETE')).s, 200); assert.equal(await A(), undefined);
  // phone alerts: one when offline, one when back, also when the web app slept or restarted in between
  assert.equal((await api('/api/push/test', 'POST', {})).s, 400); assert.equal((await fetch(U + '/api/push')).status, 401); assert.equal((await api('/api/push', 'POST', { endpoint: 'http://x/', keys: {} })).s, 400);
  assert.ok((await api('/api/push')).j.key.length > 80); assert.equal((await api('/api/push', 'POST', { endpoint: 'https://localhost:3988/p', keys: { p256dh: ph.getPublicKey('base64url'), auth: secret.toString('base64url') } })).s, 200);
  assert.equal((await api('/api/push/test', 'POST', {})).s, 200); assert.equal(got.pop().title, 'Test alert');
  await poll(); await wait(2000); await poll(); await wait(2000); await poll(); assert.equal(got.length, 0, 'no alert while it reports'); pushStatus = 500; await wait(5500); assert.equal(got.length, 0); pushStatus = 201; await wait(1000); assert.equal(got.length, 1, 'tries again until delivered'); assert.equal(got[0].title, 'Hotspot is offline'); assert.match(got[0].body, /since \d\d:\d\d\./);
  await wait(1500); await stop(); await start(); s = (await api('/api/state')).j; assert.ok(s.router && !s.router.connected, 'remembers the router after a restart'); await wait(5000); assert.equal(got.length, 1, 'no second alert');
  await poll(); await wait(400); assert.equal(got.length, 2); assert.equal(got[1].title, 'Hotspot is back online'); await poll(); await wait(300); assert.equal(got.length, 2); assert.ok(!JSON.stringify((await api('/api/state')).j).includes('privateKey'));
  pushStatus = 410; await api('/api/push/test', 'POST', {}); assert.equal((await api('/api/state')).j.phones, 0, 'forgets phones that left');
  for (let i = 0; i < 9; i++) var l = await api('/api/login', 'POST', { password: 'x' }); assert.equal(l.s, 429);
  console.log('ALL TESTS PASSED'); await stop(); phones.close(); fs.rmSync(dir, { recursive: true }); await db.end();
})().catch(e => { console.error('FAILED:', e); srv?.kill(); process.exit(1); });
