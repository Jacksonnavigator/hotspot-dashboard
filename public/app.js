const $ = (s, e = document) => e.querySelector(s), $$ = (s, e = document) => [...e.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tsh = n => 'Tsh ' + Number(n).toLocaleString('en-US'), TZ = 'Africa/Dar_es_Salaam';
const when = t => t ? new Date(t * 1000).toLocaleString('en-GB', { timeZone: TZ, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
const left = s => { if (s <= 0) return 'ended'; const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60); return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`; };
const size = b => b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : Math.round(b / 1e6) + ' MB';
const PK = { '1-day': '1 day', '2-days': '2 days', '3-days': '3 days', '7-days': '1 week', '30-days': '1 month' }, pk = p => PK[p] || p || 'Unknown';
const ST = { new: 'Unused', sold: 'Sold, not used yet', active: 'In use', expired: 'Finished', removed: 'Removed' };
let S = null, tab = location.hash.slice(1) || 'home', F = { q: '', status: '', batch: '', page: 1 }, timer, cmd = '', shown = '', seen = 0, want = '1-day';
async function api(u, m, b) {
  let r; try { r = await fetch(u, { method: m || 'GET', headers: b ? { 'Content-Type': 'application/json' } : {}, body: b && JSON.stringify(b) }); } catch { throw new Error('No connection to the web app. Check your internet.'); }
  const j = await r.json().catch(() => ({})); if (r.status === 401 && u !== '/api/login') { show(false); throw new Error('Please sign in'); } if (!r.ok) throw new Error(j.error || 'Something went wrong'); return j;
}
const toast = t => { $('#toast').textContent = t; clearTimeout(toast.t); toast.t = setTimeout(() => $('#toast').textContent = '', 4000); };
const ask = (t, yes) => new Promise(ok => { const d = $('#ask'); $('p', d).textContent = t; $('.main', d).textContent = yes; $$('button', d).forEach(b => b.onclick = () => d.close(b.value)); d.onclose = () => ok(d.returnValue === 'yes'); d.returnValue = ''; d.showModal(); });
const show = on => { $('#app').hidden = !on; $('#login').hidden = on; if (!on) { clearInterval(timer); timer = null; $('#pw').focus(); } };

// Charts: one series each, so the heading names it and no legend is needed. The Money table lists the same numbers.
const nice = (m, steps = [1, 2, 3, 5, 10]) => { const p = 10 ** Math.floor(Math.log10(m || 1)); return steps.map(k => k * p).find(v => v >= m) || 1; };
const short = v => v >= 1e6 ? v / 1e6 + 'M' : v >= 1e4 ? v / 1e3 + 'K' : v.toLocaleString('en-US');
function bars(el, data) {
  const W = el.clientWidth || 340, H = 240, L = 44, B = 24, top = nice(Math.max(1000, ...data.map(d => d.amount))), y = v => 10 + (H - B - 10) * (1 - v / top), w = (W - L) / data.length, bw = Math.min(24, w - 2);
  el.innerHTML = `<svg class="ch" viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="Income per day for the last 30 days">${[0, .5, 1].map(k => `<line x1="${L}" x2="${W}" y1="${y(top * k)}" y2="${y(top * k)}" stroke="#c3cbec"/><text x="${L - 8}" y="${y(top * k) + 4}" text-anchor="end">${short(top * k)}</text>`).join('')}
  ${data.map((d, i) => { const x = L + i * w + (w - bw) / 2, h = y(0) - y(d.amount), r = Math.min(4, bw / 2, h); return (d.amount ? `<path d="M${x},${y(0)}v${-(h - r)}q0,${-r} ${r},${-r}h${bw - 2 * r}q${r},0 ${r},${r}v${h - r}z" fill="var(--blue)"/>` : '') + `<rect x="${L + i * w}" y="0" width="${w}" height="${H - B}" fill="transparent" data-tip="${esc(label(d.d))}: ${tsh(d.amount)}, ${d.count} sold"/>`; }).join('')}
  ${[0, 9, 19, 29].map(i => `<text x="${L + (i + .5) * w}" y="${H - 5}" text-anchor="${i === 29 ? 'end' : i ? 'middle' : 'start'}">${label(data[i].d)}</text>`).join('')}</svg>`;
}
const label = d => new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
function line(el, h) {
  if (h.length < 2) { el.innerHTML = '<p class="empty">The chart starts after about 10 minutes of reports from the router.</p>'; return; }
  const W = el.clientWidth || 340, H = 190, L = 30, B = 24, top = Math.max(2, nice(Math.max(...h.map(p => p[1])), [1, 2, 4, 6, 8, 10])), t0 = h[0][0], t1 = h.at(-1)[0], x = t => L + (W - L - 8) * (t - t0) / (t1 - t0 || 1), y = v => 10 + (H - B - 10) * (1 - v / top), segs = [];
  h.forEach((p, i) => (!i || p[0] - h[i - 1][0] > 900) ? segs.push([p]) : segs.at(-1).push(p)); // a gap means the router was not reporting
  el.innerHTML = `<svg class="ch" viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="People online over the last 24 hours">${[0, .5, 1].map(k => `<line x1="${L}" x2="${W}" y1="${y(top * k)}" y2="${y(top * k)}" stroke="#c3cbec"/><text x="${L - 8}" y="${y(top * k) + 4}" text-anchor="end">${top * k}</text>`).join('')}
  ${segs.map(s => `<polyline points="${s.map(p => x(p[0]).toFixed(1) + ',' + y(p[1]).toFixed(1)).join(' ')}" fill="none" stroke="var(--blue)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`).join('')}<circle cx="${x(t1)}" cy="${y(h.at(-1)[1])}" r="4.5" fill="var(--blue)" stroke="var(--mist)" stroke-width="2"/>
  <text x="${L}" y="${H - 5}">${when(t0)}</text><text x="${W}" y="${H - 5}" text-anchor="end">now</text><line id="ch" y1="10" y2="${H - B}" stroke="#59608f" visibility="hidden"/><rect x="${L}" width="${W - L}" height="${H - B}" fill="transparent"/></svg>`;
  $('rect', el).onpointermove = e => { const b = $('svg', el).getBoundingClientRect(), t = t0 + (e.clientX - b.left - L) / (W - L - 8) * (t1 - t0), p = h.reduce((a, c) => Math.abs(c[0] - t) < Math.abs(a[0] - t) ? c : a); $('#ch', el).setAttribute('x1', x(p[0])); $('#ch', el).setAttribute('x2', x(p[0])); $('#ch', el).setAttribute('visibility', 'visible'); tip(e, `${when(p[0])}: ${p[1]} online, ${p[2]} Mbps down`); };
  $('rect', el).onpointerleave = () => { $('#ch', el).setAttribute('visibility', 'hidden'); $('#tip').hidden = true; };
}
const tip = (e, t) => { const T = $('#tip'); T.textContent = t; T.hidden = false; T.style.left = Math.max(8, Math.min(innerWidth - T.offsetWidth - 8, e.clientX - T.offsetWidth / 2)) + 'px'; T.style.top = Math.max(8, e.clientY - 48) + 'px'; };
addEventListener('pointermove', e => { const t = e.target.closest?.('[data-tip]'); if (t) tip(e, t.dataset.tip); else if (!e.target.closest?.('#net')) $('#tip').hidden = true; });

// The map: each dot is a customer. The closer to the hotspot, the less time they have left.
const RING = [[1800, 78, '30 min'], [86400, 160, '1 day'], [604800, 242, '1 week'], [2592000, 324, '1 month']];
const reach = s => { let a = [60, 34]; for (const [t, r] of RING) { if (s <= t) return a[1] + (r - a[1]) * Math.max(0, Math.log(Math.max(s, a[0]) / a[0]) / Math.log(t / a[0])); a = [t, r]; } return 338; };
function map(on) {
  const cx = 360, cy = 372, at = (r, d) => [cx + r * Math.cos(d * Math.PI / 180), cy - r * Math.sin(d * Math.PI / 180)], n = on.length, pos = {};
  [...on].sort((a, b) => a.code < b.code ? -1 : 1).forEach((o, i) => pos[o.code] = 14 + 152 * ((i * .618034 + .35) % 1)); // spread evenly, same place every time
  return `<svg class="map" viewBox="0 0 720 392" role="group" aria-label="${n} customers around the hotspot. The closer to the centre, the less time left.">
  ${RING.map(([, r], i) => `<path class="ring" d="M${cx - r} ${cy}a${r} ${r} 0 0 1 ${2 * r} 0" opacity="${[.62, .46, .32, .2][i]}" stroke-width="1.5"/>`).join('')}
  <circle class="pulse" id="pulse" cx="${cx}" cy="${cy}" r="338"/>
  ${RING.map(([, r, t]) => { const [x, y] = at(r, 90); return `<rect x="${x - 36}" y="${y - 12}" width="72" height="24" fill="#2233c9"/><text x="${x}" y="${y + 5}" text-anchor="middle">${t}</text>`; }).join('')}
  ${on.map(o => { const s = (o.expires_at || S.now + 86400) - S.now; const q = reach(s), gap = q < 110 ? 42 : 10; let d = pos[o.code]; d = d < 90 ? 14 + (d - 14) * (76 - gap) / 76 : 90 + gap + (d - 90) * (76 - gap) / 76; const [x, y] = at(q, d); return `<circle class="who ${s < 1800 ? 'soon' : ''}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${n > 40 ? 6 : 9}"/><circle class="hit" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="19" data-find="${esc(o.code)}" data-tip="${esc(o.code)}: ${pk(o.profile)}, ${left(s)} left"/>`; }).join('')}
  <circle cx="${cx}" cy="${cy}" r="13" fill="#fff"/></svg>`;
}
const head = t => `<h1 class="title">${t}</h1>`;
const views = {
  home() {
    const r = S.router, m = S.money, on = r?.connected ? [...S.online].sort((a, b) => (a.expires_at || 9e9) - (b.expires_at || 9e9)) : [], ending = on.filter(o => o.expires_at && o.expires_at - S.now < 1800).length;
    const words = !r ? ['Ready for your router', `<p>Connect the MikroTik once and your customers appear here live, as dots around the hotspot.</p><button class="main" data-go="setup">Connect the router</button>`]
      : !r.connected ? ['Router is silent', `<p>Last heard from it ${when(r.seen)}. Check its power and the internet cable. Vouchers keep working without this page.</p>`]
      : [on.length ? `${on.length} online now` : 'Nobody online', `<p>${on.length ? (ending ? `<b>${ending === 1 ? '1 customer has' : ending + ' customers have'} under 30 minutes left.</b> ` : 'Everyone has more than 30 minutes left. ') + 'Dots move closer to the centre as time runs out.' : 'Customers appear here as soon as they enter a voucher.'}</p>`];
    return `<div class="sky"><div class="in"><div class="say"><h1>${words[0]}</h1>${words[1]}</div>${map(on)}</div></div><div class="in page">
    <div class="sum" style="margin-top:0"><div><span>Earned today</span><b>${tsh(m.today)}</b></div><div><span>Last 7 days</span><b>${tsh(m.week)}</b></div><div><span>This month</span><b>${tsh(m.month)}</b></div></div>
    <section><h2>Vouchers left to sell</h2><div class="tix">${S.packages.map(p => `<button class="tk ${p.left < 5 ? 'low' : ''}" data-new="${esc(p.profile)}"><div class="a"><b>${pk(p.profile)}</b><span>${tsh(p.price)}</span></div><div class="b"><span>${p.left} left</span><i>Create more</i></div></button>`).join('')}</div></section>
    <div class="cols"><section><h2>Who ends first</h2>${on.length ? `<ul class="people">${on.slice(0, 8).map(o => { const s = (o.expires_at || 0) - S.now, days = parseInt(o.profile) || 1, soon = o.expires_at && s < 1800; return `<li><span class="code">${esc(o.code)}</span><span class="left ${soon ? 'soon' : ''}">${o.expires_at ? left(s) + ' left' : 'just started'}</span><span class="sub">${pk(o.profile)}, used ${size(o.used)}</span><span class="sub" style="text-align:right">online ${esc(o.uptime)}</span><span class="meter ${soon ? 'soon' : ''}"><i style="width:${Math.max(1, Math.min(100, s / (days * 864)))}%"></i></span></li>`; }).join('')}</ul>${on.length > 8 ? `<button class="ghost" data-online="1" style="margin-top:14px">See all ${on.length}</button>` : ''}` : `<p class="empty">${r?.connected ? 'Nobody is online right now.' : 'This list fills up when the router is connected.'}</p>`}</section>
    <div><section style="margin-bottom:44px"><h2>People online, last 24 hours</h2><div id="net"></div></section>${r ? `<section><h2>Router</h2><table><tr><td>Internet in use</td><td class="r">${r.down.toFixed(1)} Mbps down, ${r.up.toFixed(1)} up</td></tr><tr><td>Processor</td><td class="r">${r.cpu}%</td></tr><tr><td>Memory</td><td class="r">${r.mem}%</td></tr><tr><td>Running for</td><td class="r">${esc(r.uptime)}</td></tr></table></section>` : ''}</div></div></div>`;
  },
  vouchers: () => `<div class="in page">${head('Vouchers')}<div class="filters"><input id="q" type="search" inputmode="numeric" placeholder="Find a code" aria-label="Find a code" value="${esc(F.q)}"><select id="fs" aria-label="Status"><option value="">All statuses</option><option value="online" ${F.status === 'online' ? 'selected' : ''}>Online now</option>${Object.entries(ST).map(([k, v]) => `<option value="${k}" ${F.status === k ? 'selected' : ''}>${v}</option>`).join('')}</select><select id="fb" aria-label="Batch"><option value="">All batches</option>${S.batches.map(b => `<option value="${b.id}" ${+F.batch === b.id ? 'selected' : ''}>Batch ${b.id}</option>`).join('')}</select></div><div id="list"><p class="empty">Loading...</p></div></div>`,
  batches: () => `<div class="in page">${head('Create vouchers')}<section class="make"><form id="make"><fieldset class="pick"><legend>Package</legend>${S.packages.map(p => `<label><input type="radio" name="mp" value="${esc(p.profile)}" ${p.profile === want ? 'checked' : ''}><span>${pk(p.profile)}<small>${tsh(p.price)}</small></span></label>`).join('')}</fieldset><div><label for="mq">How many, up to 200</label><input id="mq" type="number" inputmode="numeric" min="1" max="200" value="40" required></div><div><label for="mn">Note, only you see it (optional)</label><input id="mn" maxlength="60" placeholder="Example: Juma's shop"></div><button class="main" id="mk"></button></form>
    <div><div class="tk big" aria-hidden="true"><div class="a"><b>${esc(S.settings.wifi)}</b><em id="pv"></em></div><div class="b"><span class="num">12345678</span><p>Unganisha WiFi, ingiza namba hii<br>Msaada: ${esc(S.settings.support)}</p></div></div><p class="sub" id="sumup" style="margin-top:14px"></p></div></section>
    <section><h2>Your batches</h2><div id="bl"></div></section></div>`,
  money() {
    const m = S.money, days = S.daily.filter(d => d.count).reverse();
    return `<div class="in page">${head(tsh(m.month) + ' this month')}<div class="sum"><div><span>Today</span><b>${tsh(m.today)}</b></div><div><span>Last 7 days</span><b>${tsh(m.week)}</b></div><div><span>All time</span><b>${tsh(m.total)}</b></div><div><span>Still to sell</span><b>${tsh(m.stock)}</b></div></div>
    <section><h2>Income per day, last 30 days</h2><div id="inc"></div></section>
    <div class="cols"><section><h2>By package</h2><table><tr><th>Package</th><th class="r">Sold</th><th class="r" style="padding-left:12px">Left</th><th class="r">Income</th></tr>${S.packages.map(p => `<tr><td>${pk(p.profile)}</td><td class="r">${p.sold}</td><td class="r">${p.left}</td><td class="r">${tsh(p.income)}</td></tr>`).join('')}</table></section>
    <section><h2>By day</h2>${days.length ? `<table><tr><th>Day</th><th class="r">Sold</th><th class="r">Income</th></tr>${days.map(d => `<tr><td>${label(d.d)}</td><td class="r">${d.count}</td><td class="r">${tsh(d.amount)}</td></tr>`).join('')}</table>` : '<p class="empty">No sales in the last 30 days. Mark a voucher as sold, or wait for a customer to use one.</p>'}</section></div>
    <p class="sub" style="margin:36px 0 16px;max-width:62ch">A voucher counts as income when you mark it sold, or when a customer first uses it, whichever comes first.</p><a class="btn" href="/api/sales.csv">Download all sales for Excel</a></div>`;
  },
  setup: () => `<div class="in page">${head('Setup')}<div class="cols"><section><h2>Prices</h2><p class="sub" style="margin-bottom:20px">New prices apply to new batches. Vouchers you already made keep their price. The prices on your Wi-Fi login page are separate.</p>${S.packages.map(p => `<form class="price" data-p="${esc(p.profile)}"><div><label for="p-${esc(p.profile)}">${pk(p.profile)} (Tsh)</label><input id="p-${esc(p.profile)}" type="number" inputmode="numeric" min="0" value="${p.price}" required></div><button class="ghost">Save</button></form>`).join('')}</section>
    <div><section style="margin-bottom:44px"><h2>Router connection</h2><p class="sub">${S.router ? `Last report ${when(S.router.seen)}.` : 'The router has not connected yet.'} ${S.pending ? S.pending + ' changes waiting for the router.' : ''}</p>${cmd ? `<pre id="cmd">${esc(cmd)}</pre><button class="main" id="copy">Copy command</button><p class="sub" style="margin-top:12px">Paste this into the WinBox terminal. It contains a secret key, so don't share it.</p>` : `<button class="${S.router ? 'ghost' : 'main'}" id="conn" style="margin-top:16px">Show connection command</button>`}</section>
    <section><h2>Printed on vouchers</h2><form id="set" class="stack"><div><label for="sw">Wi-Fi name</label><input id="sw" maxlength="32" value="${esc(S.settings.wifi)}" required></div><div><label for="ss">Support phone</label><input id="ss" maxlength="32" value="${esc(S.settings.support)}" required></div><button class="ghost" style="justify-self:start">Save</button></form></section></div></div></div>`
};
const drawBatches = () => { const el = $('#bl'); if (el) el.innerHTML = S.batches.length ? S.batches.map(b => `<div class="batch"><div><h3>${b.qty} x ${pk(b.profile)}, ${tsh(b.income)} earned</h3><p class="sub">Batch ${b.id}, ${when(b.created_at)}${b.note ? ', ' + esc(b.note) : ''}. ${b.sold} sold, ${b.left} left.${b.waiting ? ` <b>${b.waiting} waiting for the router.</b>` : ''}</p><div class="prog"><i style="width:${100 * b.sold / b.qty}%"></i></div></div><div class="row">${b.left ? `<a class="btn" href="/api/batches/${b.id}/vouchers.pdf">Print PDF</a>` : ''}<a class="btn" href="/api/batches/${b.id}/vouchers.csv">Excel</a><button class="ghost" data-batch="${b.id}">See codes</button></div></div>`).join('') : '<p class="empty">No batches yet. Choose a package above to make your first one.</p>'; };
async function drawList() {
  const el = $('#list'); if (!el) return; let d; try { d = await api('/api/vouchers?' + new URLSearchParams(F)); } catch (e) { return toast(e.message); } if (!$('#list')) return;
  const act = v => { const b = (a, t, c = '') => `<button class="ghost ${c}" data-act="${a}" data-code="${esc(v.code)}">${t}</button>`; return v.state === 'new' ? b('sold', 'Mark sold') + b('remove', 'Remove', 'danger') : v.state === 'sold' ? b('unsold', 'Not sold') : v.state === 'active' ? b('unlock', 'Unlock phone') + (v.online ? b('kick', 'Disconnect') : '') + b('remove', 'Remove', 'danger') : ''; };
  const info = v => v.state === 'active' ? left(v.expires_at - S.now) + ' left' : v.state === 'expired' ? 'ended ' + when(v.expires_at) : v.state === 'new' && !v.on_router ? 'waiting for the router' : '';
  const html = d.rows.length ? d.rows.map(v => `<div class="v"><div><span class="code">${esc(v.code)}</span><br><span class="sub">${pk(v.profile)}, ${tsh(v.price)}</span></div><div><span class="st ${v.state}">${ST[v.state]}${v.online ? ', online' : ''}</span><br><span class="sub">${info(v)}</span></div><div class="acts">${act(v)}</div></div>`).join('') + `<div class="row" style="margin-top:20px;justify-content:space-between"><span class="sub">${d.total} voucher${d.total === 1 ? '' : 's'}</span>${d.pages > 1 ? `<span class="row"><button class="ghost" data-page="-1" ${F.page <= 1 ? 'disabled' : ''}>Back</button><span class="sub">Page ${F.page} of ${d.pages}</span><button class="ghost" data-page="1" ${F.page >= d.pages ? 'disabled' : ''}>Next</button></span>` : ''}</div>` : `<p class="empty">${F.q || F.status || F.batch ? 'No vouchers match. Try another status or batch.' : 'No vouchers yet. Create a batch, or connect the router to bring in the ones it already has.'}</p>`;
  if (el._h !== html) { el._h = html; el.innerHTML = html; }
}
function draw(live) {
  const r = S.router; $('#wifi').textContent = S.settings.wifi; $('#link').className = r ? r.connected ? 'ok' : 'bad' : ''; $('#link').textContent = !r ? 'Router not connected yet' : r.connected ? 'Router connected' : `Router silent since ${when(r.seen)}`;
  if (!views[tab]) tab = 'home'; $$('nav button').forEach(b => b.dataset.t === tab ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  if (!(live && ['vouchers', 'batches', 'setup'].includes(tab))) { const h = views[tab](); if (!live || h !== shown) { $('#view').innerHTML = h; shown = h; } } // never redraw a form while someone is typing
  if (tab === 'home' && S.router && S.router.seen !== seen) { if (seen) { const p = $('#pulse'); p.classList.remove('go'); p.getBoundingClientRect(); p.classList.add('go'); } seen = S.router.seen; } // one ring goes out each time the router reports
  if (tab === 'home') line($('#net'), S.history); if (tab === 'money') bars($('#inc'), S.daily); if (tab === 'batches') { drawBatches(); if (!live) sumup(); } if (tab === 'vouchers') drawList();
}
const sumup = () => { const p = S.packages.find(p => p.profile === $('[name=mp]:checked').value), n = +$('#mq').value || 0; want = p.profile; $('#pv').textContent = `${p.label} - ${tsh(p.price)}`; $('#mk').textContent = `Create ${n} voucher${n === 1 ? '' : 's'}`; $('#sumup').textContent = `These ${n} are worth ${tsh(p.price * n)} when all are sold.`; };
async function load(live) { S = await api('/api/state'); show(true); draw(live); if (!timer) timer = setInterval(() => document.hidden || load(true).catch(e => toast(e.message)), 5000); }
const go = t => { tab = t; history.replaceState(0, '', '#' + t); draw(); scrollTo(0, 0); };
$('#login').onsubmit = async e => { e.preventDefault(); const p = $('.err'); p.textContent = ''; try { await api('/api/login', 'POST', { password: $('#pw').value }); $('#pw').value = ''; await load(); } catch (x) { p.textContent = x.message; } };
$('#out').onclick = async () => { await api('/api/logout', 'POST').catch(() => {}); show(false); };
document.addEventListener('click', async e => {
  const f = e.target.closest('[data-find]'); if (f) { F = { q: f.dataset.find, status: '', batch: '', page: 1 }; return go('vouchers'); }
  const b = e.target.closest('button'); if (!b) return; const d = b.dataset;
  try {
    if (d.t) go(d.t); if (d.go) go(d.go); if (d.new) { want = d.new; go('batches'); } if (d.online) { F = { q: '', status: 'online', batch: '', page: 1 }; go('vouchers'); } if (d.batch) { F = { q: '', status: '', batch: d.batch, page: 1 }; go('vouchers'); } if (d.page) { F.page += +d.page; drawList(); }
    if (d.act) {
      const Q = { remove: ['Remove ' + d.code + '? The code stops working and this can\'t be undone.', 'Remove'], kick: ['Disconnect ' + d.code + '? The customer can sign in again with the same code.', 'Disconnect'], unlock: ['Let ' + d.code + ' move to another phone? It locks to the next phone that uses it, and the days keep counting.', 'Unlock'] }[d.act];
      if (Q && !(await ask(...Q))) return; b.disabled = true; await api(`/api/vouchers/${encodeURIComponent(d.code)}/${d.act}`, 'POST', {}); toast({ sold: 'Marked as sold', unsold: 'Marked as not sold' }[d.act] || 'Sent. The router does it within 30 seconds.'); await load(true);
    }
    if (b.id === 'conn') { cmd = (await api('/api/connect')).command; draw(); } if (b.id === 'copy') { await navigator.clipboard.writeText(cmd); toast('Copied'); }
  } catch (x) { toast(x.message); b.disabled = false; }
});
document.addEventListener('input', e => { if (e.target.id === 'q') { F.q = e.target.value; F.page = 1; clearTimeout(F.t); const t = setTimeout(drawList, 250); Object.defineProperty(F, 't', { value: t, configurable: true, enumerable: false }); } if (e.target.id === 'mq' || e.target.name === 'mp') sumup(); });
document.addEventListener('change', e => { if (e.target.id === 'fs') { F.status = e.target.value; F.page = 1; drawList(); } if (e.target.id === 'fb') { F.batch = e.target.value; F.page = 1; drawList(); } });
document.addEventListener('submit', async e => {
  if (e.target.id === 'login') return; e.preventDefault(); const f = e.target, b = $('button', f); b.disabled = true;
  try {
    if (f.id === 'make') { const n = $('#mq').value, r = await api('/api/batches', 'POST', { profile: want, qty: +n, note: $('#mn').value }); toast(`Batch ${r.id} created. The router adds the codes within a minute.`); $('#mn').value = ''; await load(true); }
    if (f.id === 'set') { await api('/api/settings', 'PUT', { wifi: $('#sw').value, support: $('#ss').value }); toast('Saved'); await load(true); }
    if (f.dataset.p) { await api('/api/packages/' + f.dataset.p, 'PUT', { price: +$('input', f).value }); toast('Price saved'); await load(true); }
  } catch (x) { toast(x.message); } b.disabled = false;
});
addEventListener('resize', () => S && ['home', 'money'].includes(tab) && draw(true));
load().catch(() => show(false));
