const $ = (s, e = document) => e.querySelector(s), $$ = (s, e = document) => [...e.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tsh = n => 'Tsh ' + Number(n).toLocaleString('en-US'), TZ = 'Africa/Dar_es_Salaam';
const when = t => t ? new Date(t * 1000).toLocaleString('en-GB', { timeZone: TZ, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
const left = s => { if (s <= 0) return 'ended'; const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60); return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`; };
const size = b => b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : Math.round(b / 1e6) + ' MB';
const PK = { '1-day': '1 day', '2-days': '2 days', '3-days': '3 days', '7-days': '1 week', '30-days': '1 month' }, pk = p => PK[p] || p || 'Unknown';
const ST = { new: 'Unused', sold: 'Sold, not used yet', active: 'In use', expired: 'Finished', removed: 'Removed' };
let S = null, tab = location.hash.slice(1) || 'home', F = { q: '', status: '', batch: '', page: 1 }, timer, cmd = '';
async function api(u, m, b) {
  let r; try { r = await fetch(u, { method: m || 'GET', headers: b ? { 'Content-Type': 'application/json' } : {}, body: b && JSON.stringify(b) }); } catch { throw new Error('No connection to the web app. Check your internet.'); }
  const j = await r.json().catch(() => ({})); if (r.status === 401 && u !== '/api/login') { show(false); throw new Error('Please sign in'); } if (!r.ok) throw new Error(j.error || 'Something went wrong'); return j;
}
const toast = t => { $('#toast').textContent = t; clearTimeout(toast.t); toast.t = setTimeout(() => $('#toast').textContent = '', 4000); };
const ask = (t, yes) => new Promise(ok => { const d = $('#ask'); $('p', d).textContent = t; $('.main', d).textContent = yes; $$('button', d).forEach(b => b.onclick = () => d.close(b.value)); d.onclose = () => ok(d.returnValue === 'yes'); d.returnValue = ''; d.showModal(); });
const show = on => { $('#app').hidden = !on; $('#login').hidden = on; if (!on) { clearInterval(timer); timer = null; $('#pw').focus(); } };

// Charts: one series each, so the heading names it and no legend is needed. The Money table lists the same numbers.
const nice = m => { const p = 10 ** Math.floor(Math.log10(m || 1)); return [1, 2, 5, 10].map(k => k * p).find(v => v >= m) || 1; };
const short = v => v >= 1e6 ? v / 1e6 + 'M' : v >= 1e4 ? v / 1e3 + 'K' : v.toLocaleString('en-US');
function bars(el, data) {
  const W = el.clientWidth || 340, H = 190, L = 44, B = 24, top = nice(Math.max(1000, ...data.map(d => d.amount))), y = v => 10 + (H - B - 10) * (1 - v / top), w = (W - L) / data.length, bw = Math.min(24, w - 2);
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="Income per day for the last 30 days">${[0, .5, 1].map(k => `<line x1="${L}" x2="${W}" y1="${y(top * k)}" y2="${y(top * k)}" stroke="#22364a"/><text x="${L - 8}" y="${y(top * k) + 4}" text-anchor="end">${short(top * k)}</text>`).join('')}
  ${data.map((d, i) => { const x = L + i * w + (w - bw) / 2, h = y(0) - y(d.amount), r = Math.min(4, bw / 2, h); return (d.amount ? `<path d="M${x},${y(0)}v${-(h - r)}q0,${-r} ${r},${-r}h${bw - 2 * r}q${r},0 ${r},${r}v${h - r}z" fill="var(--bar)"/>` : '') + `<rect x="${L + i * w}" y="0" width="${w}" height="${H - B}" fill="transparent" data-tip="${esc(label(d.d))}: ${tsh(d.amount)}, ${d.count} sold"/>`; }).join('')}
  ${[0, 9, 19, 29].map(i => `<text x="${L + (i + .5) * w}" y="${H - 5}" text-anchor="${i === 29 ? 'end' : i ? 'middle' : 'start'}">${label(data[i].d)}</text>`).join('')}</svg>`;
}
const label = d => new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
function line(el, h) {
  if (h.length < 2) { el.innerHTML = '<p class="empty">The chart starts after about 10 minutes of reports from the router.</p>'; return; }
  const W = el.clientWidth || 340, H = 150, L = 30, B = 24, top = Math.max(2, nice(Math.max(...h.map(p => p[1])))), t0 = h[0][0], t1 = h.at(-1)[0], x = t => L + (W - L - 8) * (t - t0) / (t1 - t0 || 1), y = v => 10 + (H - B - 10) * (1 - v / top), segs = [];
  h.forEach((p, i) => (!i || p[0] - h[i - 1][0] > 900) ? segs.push([p]) : segs.at(-1).push(p)); // a gap means the router was not reporting
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="People online over the last 24 hours">${[0, .5, 1].map(k => `<line x1="${L}" x2="${W}" y1="${y(top * k)}" y2="${y(top * k)}" stroke="#22364a"/><text x="${L - 8}" y="${y(top * k) + 4}" text-anchor="end">${top * k}</text>`).join('')}
  ${segs.map(s => `<polyline points="${s.map(p => x(p[0]).toFixed(1) + ',' + y(p[1]).toFixed(1)).join(' ')}" fill="none" stroke="var(--cy)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`).join('')}<circle cx="${x(t1)}" cy="${y(h.at(-1)[1])}" r="4.5" fill="var(--cy)" stroke="var(--card)" stroke-width="2"/>
  <text x="${L}" y="${H - 5}">${when(t0)}</text><text x="${W}" y="${H - 5}" text-anchor="end">now</text><line id="ch" y1="10" y2="${H - B}" stroke="#9fb4c5" visibility="hidden"/><rect x="${L}" width="${W - L}" height="${H - B}" fill="transparent"/></svg>`;
  $('rect', el).onpointermove = e => { const b = $('svg', el).getBoundingClientRect(), t = t0 + (e.clientX - b.left - L) / (W - L - 8) * (t1 - t0), p = h.reduce((a, c) => Math.abs(c[0] - t) < Math.abs(a[0] - t) ? c : a); $('#ch', el).setAttribute('x1', x(p[0])); $('#ch', el).setAttribute('x2', x(p[0])); $('#ch', el).setAttribute('visibility', 'visible'); tip(e, `${when(p[0])}: ${p[1]} online, ${p[2]} Mbps down`); };
  $('rect', el).onpointerleave = () => { $('#ch', el).setAttribute('visibility', 'hidden'); $('#tip').hidden = true; };
}
const tip = (e, t) => { const T = $('#tip'); T.textContent = t; T.hidden = false; T.style.left = Math.max(8, Math.min(innerWidth - T.offsetWidth - 8, e.clientX - T.offsetWidth / 2)) + 'px'; T.style.top = Math.max(8, e.clientY - 48) + 'px'; };
addEventListener('pointermove', e => { const t = e.target.closest?.('[data-tip]'); if (t) tip(e, t.dataset.tip); else if (!e.target.closest?.('#net')) $('#tip').hidden = true; });

const views = {
  home() {
    const r = S.router, m = S.money, on = r?.connected ? [...S.online].sort((a, b) => (a.expires_at || 9e9) - (b.expires_at || 9e9)) : [];
    return `<div class="hero"><div><span>Earned today</span><b>${tsh(m.today)}</b></div><dl><div><dt>Last 7 days</dt><dd>${tsh(m.week)}</dd></div><div><dt>This month</dt><dd>${tsh(m.month)}</dd></div></dl></div>
    ${S.packages.filter(p => p.left < 5).length ? `<p class="note">Running low on ${S.packages.filter(p => p.left < 5).map(p => `${pk(p.profile)} (${p.left} left)`).join(', ')}. <button data-go="batches" class="ghost">Create vouchers</button></p>` : ''}
    <div class="grid two"><section class="card"><h2>${r?.connected ? on.length + ' online now' : 'Online now'}</h2>${on.length ? `<ul class="online">${on.map(o => { const s = (o.expires_at || 0) - S.now, days = parseInt(o.profile) || 1, soon = s < 1800; return `<li><span class="code">${esc(o.code)}</span><span class="left ${soon ? 'soon' : ''}">${o.expires_at ? left(s) + ' left' : 'just started'}</span><span class="sub">${pk(o.profile)}, used ${size(o.used)}</span><span class="sub" style="text-align:right">online ${esc(o.uptime)}</span><span class="meter ${soon ? 'soon' : ''}"><i style="width:${Math.max(1, Math.min(100, s / (days * 864)))}%"></i></span></li>`; }).join('')}</ul>` : `<p class="empty">${r?.connected ? 'Nobody is online right now.' : 'The router is not reporting, so this is unknown.'}</p>`}</section>
    <div><section class="card"><h2>People online, last 24 hours</h2><div id="net"></div></section>${r ? `<section class="card"><h2>Router</h2><table><tr><td>Internet in use</td><td class="r">${r.down.toFixed(1)} Mbps down, ${r.up.toFixed(1)} up</td></tr><tr><td>Processor</td><td class="r">${r.cpu}%</td></tr><tr><td>Memory</td><td class="r">${r.mem}%</td></tr><tr><td>Running for</td><td class="r">${esc(r.uptime)}</td></tr></table></section>` : ''}</div></div>`;
  },
  vouchers: () => `<div class="filters"><input id="q" type="search" inputmode="numeric" placeholder="Find a code" aria-label="Find a code" value="${esc(F.q)}"><select id="fs" aria-label="Status"><option value="">All statuses</option><option value="online">Online now</option>${Object.entries(ST).map(([k, v]) => `<option value="${k}" ${F.status === k ? 'selected' : ''}>${v}</option>`).join('')}</select><select id="fb" aria-label="Batch"><option value="">All batches</option>${S.batches.map(b => `<option value="${b.id}" ${+F.batch === b.id ? 'selected' : ''}>Batch ${b.id}</option>`).join('')}</select></div><div id="list" class="card"><p class="empty">Loading...</p></div>`,
  batches: () => `<section class="card"><h2>Create vouchers</h2><form id="make" class="grid form"><div><label for="mp">Package</label><select id="mp">${S.packages.map(p => `<option value="${esc(p.profile)}">${pk(p.profile)}, ${tsh(p.price)}</option>`).join('')}</select></div><div><label for="mq">How many</label><input id="mq" type="number" inputmode="numeric" min="1" max="200" value="40" required></div><div><label for="mn">Note (optional)</label><input id="mn" maxlength="60" placeholder="Example: Juma's shop"></div><button class="main">Create vouchers</button></form><p class="sub" id="sumup" style="margin-top:10px"></p></section>
    <section class="card"><h2>Batches</h2><div id="bl"></div></section>`,
  money() {
    const m = S.money, days = S.daily.filter(d => d.count).reverse();
    return `<div class="hero"><div><span>This month</span><b>${tsh(m.month)}</b></div><dl><div><dt>Today</dt><dd>${tsh(m.today)}</dd></div><div><dt>Last 7 days</dt><dd>${tsh(m.week)}</dd></div><div><dt>All time</dt><dd>${tsh(m.total)}</dd></div><div><dt>Unsold vouchers</dt><dd>${tsh(m.stock)}</dd></div></dl></div>
    <section class="card"><h2>Income per day, last 30 days</h2><div id="inc"></div></section>
    <div class="grid two"><section class="card"><h2>By package</h2><table><tr><th>Package</th><th class="r">Sold</th><th class="r">Unsold</th><th class="r">Income</th></tr>${S.packages.map(p => `<tr><td>${pk(p.profile)}</td><td class="r">${p.sold}</td><td class="r">${p.left}</td><td class="r">${tsh(p.income)}</td></tr>`).join('')}</table></section>
    <section class="card"><h2>By day</h2>${days.length ? `<table><tr><th>Day</th><th class="r">Sold</th><th class="r">Income</th></tr>${days.map(d => `<tr><td>${label(d.d)}</td><td class="r">${d.count}</td><td class="r">${tsh(d.amount)}</td></tr>`).join('')}</table>` : '<p class="empty">No sales in the last 30 days.</p>'}</section></div>
    <p class="sub" style="margin-bottom:14px">A voucher counts as income when you mark it sold, or when a customer first uses it, whichever comes first.</p><a class="btn" href="/api/sales.csv">Download all sales for Excel</a>`;
  },
  setup: () => `<div class="grid two"><section class="card"><h2>Prices</h2><p class="sub" style="margin-bottom:14px">New prices apply to new batches. Vouchers you already made keep their price. The prices on your Wi-Fi login page are separate.</p>${S.packages.map(p => `<form class="row price" data-p="${esc(p.profile)}" style="margin-bottom:12px;flex-wrap:nowrap;align-items:end"><div style="flex:1"><label for="p-${esc(p.profile)}">${pk(p.profile)} (Tsh)</label><input id="p-${esc(p.profile)}" type="number" inputmode="numeric" min="0" value="${p.price}" required></div><button class="ghost" style="min-height:46px">Save</button></form>`).join('')}</section>
    <div><section class="card"><h2>Printed on vouchers</h2><form id="set"><label for="sw">Wi-Fi name</label><input id="sw" maxlength="32" value="${esc(S.settings.wifi)}" required><label for="ss" style="margin-top:12px">Support phone</label><input id="ss" maxlength="32" value="${esc(S.settings.support)}" required><button class="ghost" style="margin-top:14px">Save</button></form></section>
    <section class="card"><h2>Router connection</h2><p class="sub">${S.router ? `Last report ${when(S.router.seen)}.` : 'The router has not connected yet.'} ${S.pending ? S.pending + ' changes waiting for the router.' : ''}</p>${cmd ? `<pre id="cmd">${esc(cmd)}</pre><button class="ghost" id="copy">Copy</button><p class="sub" style="margin-top:12px">Paste this into the WinBox terminal. It contains a secret key, so don't share it.</p>` : '<button class="ghost" id="conn" style="margin-top:14px">Show connection command</button>'}</section></div></div>`
};
const drawBatches = () => { const el = $('#bl'); if (el) el.innerHTML = S.batches.length ? S.batches.map(b => `<div class="batch"><div class="top"><strong>Batch ${b.id}: ${b.qty} x ${pk(b.profile)}</strong><strong>${tsh(b.income)}</strong></div><p class="sub">${when(b.created_at)}${b.note ? ', ' + esc(b.note) : ''}. ${b.sold} sold, ${b.left} left.${b.waiting ? ` <span style="color:var(--warn)">${b.waiting} waiting for the router.</span>` : ''}</p><div class="row">${b.left ? `<a class="btn" href="/api/batches/${b.id}/vouchers.pdf">Download PDF</a>` : ''}<a class="btn" href="/api/batches/${b.id}/vouchers.csv">Download Excel</a><button class="ghost" data-batch="${b.id}">See codes</button></div></div>`).join('') : '<p class="empty">No batches yet. Create your first one above.</p>'; };
async function drawList() {
  const el = $('#list'); if (!el) return; let d; try { d = await api('/api/vouchers?' + new URLSearchParams(F)); } catch (e) { return toast(e.message); } if (!$('#list')) return;
  const act = v => { const b = (a, t, c = '') => `<button class="ghost ${c}" data-act="${a}" data-code="${esc(v.code)}">${t}</button>`; return v.state === 'new' ? b('sold', 'Mark sold') + b('remove', 'Remove', 'danger') : v.state === 'sold' ? b('unsold', 'Not sold') : v.state === 'active' ? b('unlock', 'Unlock phone') + (v.online ? b('kick', 'Disconnect') : '') + b('remove', 'Remove', 'danger') : ''; };
  const info = v => v.state === 'active' ? left(v.expires_at - S.now) + ' left' : v.state === 'expired' ? 'ended ' + when(v.expires_at) : v.state === 'new' && !v.on_router ? 'waiting for the router' : '';
  const html = d.rows.length ? `<div class="scroll"><table>${d.rows.map(v => `<tr><td><span class="code">${esc(v.code)}</span><br><span class="sub">${pk(v.profile)}, ${tsh(v.price)}</span></td><td class="wide"><span class="st ${v.state}">${ST[v.state]}${v.online ? ', online' : ''}</span><br><span class="sub">${info(v)}</span></td><td class="r"><div class="phone" style="margin-bottom:8px"><span class="st ${v.state}">${ST[v.state]}</span><br><span class="sub">${info(v)}</span></div><div class="acts">${act(v)}</div></td></tr>`).join('')}</table></div><div class="row" style="margin-top:14px;justify-content:space-between"><span class="sub">${d.total} vouchers</span>${d.pages > 1 ? `<span class="row"><button class="ghost" data-page="-1" ${F.page <= 1 ? 'disabled' : ''}>Back</button><span class="sub">Page ${F.page} of ${d.pages}</span><button class="ghost" data-page="1" ${F.page >= d.pages ? 'disabled' : ''}>Next</button></span>` : ''}</div>` : '<p class="empty">No vouchers match.</p>';
  if (el._h !== html) { el._h = html; el.innerHTML = html; }
}
function draw(live) {
  const r = S.router; $('#wifi').textContent = S.settings.wifi; $('#link').className = r ? r.connected ? 'ok' : 'bad' : ''; $('#link').textContent = !r ? 'Router not connected yet' : r.connected ? 'Router connected' : `Router silent since ${when(r.seen)}`;
  if (!views[tab]) tab = 'home'; $$('nav button').forEach(b => b.dataset.t === tab ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  if (!(live && ['vouchers', 'batches', 'setup'].includes(tab))) $('#view').innerHTML = views[tab](); // never redraw a form while someone is typing
  if (tab === 'home') line($('#net'), S.history); if (tab === 'money') bars($('#inc'), S.daily); if (tab === 'batches') { drawBatches(); if (!live) sumup(); } if (tab === 'vouchers') drawList();
}
const sumup = () => { const p = S.packages.find(p => p.profile === $('#mp').value), n = +$('#mq').value || 0; $('#sumup').textContent = `Worth ${tsh(p.price * n)} when all are sold.`; };
async function load(live) { S = await api('/api/state'); show(true); draw(live); if (!timer) timer = setInterval(() => document.hidden || load(true).catch(e => toast(e.message)), 5000); }
const go = t => { tab = t; history.replaceState(0, '', '#' + t); draw(); scrollTo(0, 0); };
$('#login').onsubmit = async e => { e.preventDefault(); const p = $('.err'); p.textContent = ''; try { await api('/api/login', 'POST', { password: $('#pw').value }); $('#pw').value = ''; await load(); } catch (x) { p.textContent = x.message; } };
$('#out').onclick = async () => { await api('/api/logout', 'POST').catch(() => {}); show(false); };
document.addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return; const d = b.dataset;
  try {
    if (d.t) go(d.t); if (d.go) go(d.go); if (d.batch) { F = { q: '', status: '', batch: d.batch, page: 1 }; go('vouchers'); } if (d.page) { F.page += +d.page; drawList(); }
    if (d.act) {
      const Q = { remove: ['Remove ' + d.code + '? The code stops working and this can\'t be undone.', 'Remove'], kick: ['Disconnect ' + d.code + '? The customer can sign in again with the same code.', 'Disconnect'], unlock: ['Let ' + d.code + ' move to another phone? It locks to the next phone that uses it, and the days keep counting.', 'Unlock'] }[d.act];
      if (Q && !(await ask(...Q))) return; b.disabled = true; await api(`/api/vouchers/${encodeURIComponent(d.code)}/${d.act}`, 'POST', {}); toast({ sold: 'Marked as sold', unsold: 'Marked as not sold' }[d.act] || 'Sent. The router does it within 30 seconds.'); await load(true);
    }
    if (b.id === 'conn') { cmd = (await api('/api/connect')).command; draw(); } if (b.id === 'copy') { await navigator.clipboard.writeText(cmd); toast('Copied'); }
  } catch (x) { toast(x.message); b.disabled = false; }
});
document.addEventListener('input', e => { if (e.target.id === 'q') { F.q = e.target.value; F.page = 1; clearTimeout(F.t); const t = setTimeout(drawList, 250); Object.defineProperty(F, 't', { value: t, configurable: true, enumerable: false }); } if (['mp', 'mq'].includes(e.target.id)) sumup(); });
document.addEventListener('change', e => { if (e.target.id === 'fs') { F.status = e.target.value; F.page = 1; drawList(); } if (e.target.id === 'fb') { F.batch = e.target.value; F.page = 1; drawList(); } });
document.addEventListener('submit', async e => {
  if (e.target.id === 'login') return; e.preventDefault(); const f = e.target, b = $('button', f); b.disabled = true;
  try {
    if (f.id === 'make') { const n = $('#mq').value, r = await api('/api/batches', 'POST', { profile: $('#mp').value, qty: +n, note: $('#mn').value }); toast(`Batch ${r.id} created. The router adds the codes within a minute.`); $('#mn').value = ''; await load(true); }
    if (f.id === 'set') { await api('/api/settings', 'PUT', { wifi: $('#sw').value, support: $('#ss').value }); toast('Saved'); await load(true); }
    if (f.dataset.p) { await api('/api/packages/' + f.dataset.p, 'PUT', { price: +$('input', f).value }); toast('Price saved'); await load(true); }
  } catch (x) { toast(x.message); } b.disabled = false;
});
addEventListener('resize', () => S && ['home', 'money'].includes(tab) && draw(true));
load().catch(() => show(false));
