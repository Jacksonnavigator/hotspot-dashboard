const PDF = require('pdfkit'), qr = require('./qr');
// A4 sheet, 4 x 10 cards. The QR code opens the login page with the code already filled in.
module.exports = (vouchers, packages, s, out) => {
  const mm = 72 / 25.4, W = 47.5 * mm, H = 27.5 * mm, doc = new PDF({ size: 'A4', margin: 0, info: { Title: `Vouchers ${s.wifi}` } });
  doc.pipe(out);
  vouchers.forEach((v, i) => {
    const n = i % 40; if (i && !n) doc.addPage({ size: 'A4', margin: 0 });
    const x = 10 * mm + (n % 4) * W, y = 11 * mm + Math.floor(n / 4) * H, p = packages.get(v.profile), q = 14.5 * mm, tw = W - q - 5.8 * mm;
    const t = (font, size, txt, dy, w = tw) => { doc.font(font).fontSize(size); while (doc.widthOfString(txt) > w && size > 4) doc.fontSize(size -= .25); doc.text(txt, x + 2 * mm, y + dy * mm, { lineBreak: false }); };
    doc.save().lineWidth(.6).strokeColor('#999').dash(2, { space: 2 }).rect(x, y, W, H).stroke().restore().fillColor('#000');
    t('Helvetica-Bold', 11, s.wifi, 2.2, W - 4 * mm); t('Helvetica-Bold', 9.5, `${p ? p.label : v.profile} - Tsh ${v.price.toLocaleString('en-US')}`, 7.4);
    t('Courier-Bold', 17, v.code, 12); t('Helvetica', 6.5, '1. Unganisha WiFi', 18.2); t('Helvetica', 6.5, '2. Scan au ingiza namba', 20.8); t('Helvetica', 6.5, `Msaada: ${s.support}`, 23.6);
    const m = qr.matrix(qr.link(v.code)), c = q / m.length, qx = x + W - q - 1.9 * mm, qy = y + 9.4 * mm;
    m.forEach((r, i) => { for (let j = 0; j < r.length; j++) if (r[j]) { let k = j; while (r[k + 1]) k++; doc.rect(qx + j * c, qy + i * c, (k - j + 1) * c, c + .02); j = k; } }); doc.fill('#000');
  });
  doc.end();
};
