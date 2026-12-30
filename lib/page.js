// The public page: /wifi in Swahili, /wifi?lang=en in English. Prices and phone come from the dashboard.
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const COL = { 1: '#b98300', 2: '#8b3fa8', 7: '#0f8a6a', 30: '#d5472b' };
const sw = d => d === 7 ? 'Wiki 1' : d === 30 ? 'Mwezi 1' : `Siku ${d}`, en = d => d === 7 ? '1 week' : d === 30 ? '1 month' : `${d} day${d > 1 ? 's' : ''}`;
const TEXT = {
  sw: { title: 'Vifurushi vya WiFi Arusha', h: 'Lipa kwa siku, tumia intaneti.', p: 'WiFi ya vocha hapa Arusha. Chagua kifurushi, ingiza namba ya vocha, na uanze kutumia.', call: 'Piga simu', pk: 'Vifurushi', per: x => `Tsh ${x} kwa siku`, how: 'Jinsi ya kuunganisha',
    st: w => [['Unganisha WiFi', `Chagua mtandao "${w}" kwenye simu yako.`], ['Pata vocha', 'Nunua vocha ya kifurushi unachotaka.'], ['Ingiza namba', 'Ukurasa utafunguka. Andika namba ya vocha, au scan QR iliyo kwenye vocha.']],
    r: 'Mambo ya kujua', rs: ['Vocha moja ni ya simu moja. Inajifunga kwenye simu ya kwanza kuitumia.', 'Muda unaanza unapoingia mara ya kwanza, na unaendelea kuhesabika hata ukizima WiFi.', 'Muda ukiisha, intaneti inakatika. Unaweza kununua vocha nyingine.', 'Kugawa intaneti kwa hotspot ya simu hakuruhusiwi.'],
    pr: 'Taarifa tunazohifadhi', prt: 'Tunahifadhi namba ya vocha, utambulisho wa kifaa kwenye mtandao (MAC), muda wa matumizi na kiasi cha data, ili huduma ifanye kazi.', help: 'Unahitaji msaada?', helpt: 'Ukibadilisha simu au vocha ikikataa, tupigie.', other: ['English', '?lang=en'] },
  en: { title: 'Wi-Fi packages in Arusha', h: 'Pay by the day, use the internet.', p: 'Voucher Wi-Fi in Arusha. Choose a package, enter the voucher number and start browsing.', call: 'Call', pk: 'Packages', per: x => `Tsh ${x} a day`, how: 'How to connect',
    st: w => [['Join the Wi-Fi', `Choose the network "${w}" on your phone.`], ['Get a voucher', 'Buy a voucher for the package you want.'], ['Enter the number', 'A page opens. Type the voucher number, or scan the QR code on the voucher.']],
    r: 'Good to know', rs: ['One voucher works on one phone. It locks to the first phone that uses it.', 'Time starts when you first sign in, and keeps running even when your Wi-Fi is off.', 'When the time ends, the internet stops. You can buy another voucher.', 'Sharing the internet through a phone hotspot is not allowed.'],
    pr: 'Information we keep', prt: 'We keep the voucher number, the device\'s network address (MAC), the times used and the amount of data, so that the service works.', help: 'Need help?', helpt: 'If you change phones or a voucher is refused, call us.', other: ['Kiswahili', '/wifi'] },
};
module.exports = (store, english) => {
  const T = TEXT[english ? 'en' : 'sw'], name = english ? en : sw, w = esc(store.settings.wifi), tel = esc(store.settings.support), href = esc(store.settings.support.replace(/[^+\d]/g, '')), n = x => x.toLocaleString('en-US');
  const P = [...store.packages.values()].filter(p => p.price > 0).sort((a, b) => a.days - b.days);
  return `<!doctype html><html lang="${english ? 'en' : 'sw'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${w}: ${T.title}</title><meta name="description" content="${esc(T.p)}"><meta name="theme-color" content="#ffc71f"><link rel="icon" href="/icon.svg"><link rel="stylesheet" href="/wifi.css"></head><body>
<div class="top"><header><a class="logo" href="/wifi${english ? '?lang=en' : ''}"><svg viewBox="0 0 32 32" aria-hidden="true"><path d="M5 13.500a15.500 15.500 0 0 1 22 0M10 18.500a8.500 8.500 0 0 1 12 0" fill="none" stroke="#191916" stroke-width="2.800" stroke-linecap="round"/><circle cx="16" cy="24" r="2.800" fill="#191916"/></svg>${w}</a><a class="lang" href="${T.other[1]}">${T.other[0]}</a></header>
<section class="hero"><div><h1>${T.h}</h1><p>${T.p}</p><a class="call" href="tel:${href}">${T.call} ${tel}</a></div></section></div>
<main><section><h2>${T.pk}</h2><div class="tickets">${P.map(p => `<article style="--c:${COL[p.days] || '#191916'}"><h3>${name(p.days)}</h3><p class="price"><span>Tsh</span> ${n(p.price)}</p><p class="per">${p.days > 1 ? T.per(n(Math.round(p.price / p.days))) : '&nbsp;'}</p></article>`).join('')}</div></section>
<section class="two"><div><h2>${T.how}</h2><ol>${T.st(w).map(([a, b]) => `<li><b>${a}</b><span>${b}</span></li>`).join('')}</ol></div><div><h2>${T.r}</h2><ul>${T.rs.map(x => `<li>${x}</li>`).join('')}</ul></div></section>
<section class="help"><div><h2>${T.help}</h2><p>${T.helpt}</p></div><a class="call" href="tel:${href}">${T.call} ${tel}</a></section></main>
<footer><h2>${T.pr}</h2><p>${T.prt}</p><p>${w}, Arusha, Tanzania</p></footer></body></html>`;
};
