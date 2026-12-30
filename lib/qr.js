const make = require('qrcode-generator');
// Works on the hotspot's own Wi-Fi only: 10.5.50.1 is the router's address there.
exports.link = code => `http://10.5.50.1/login?username=${code}&password=${code}`;
exports.matrix = text => { const q = make(0, 'M'); q.addData(text); q.make(); const n = q.getModuleCount(); return Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => q.isDark(i, j))); };
exports.svg = text => { const m = exports.matrix(text), n = m.length; return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges"><path d="${m.flatMap((r, i) => r.map((d, j) => d ? `M${j} ${i}h1v1h-1z` : '')).join('')}" fill="#191916"/></svg>`; };
