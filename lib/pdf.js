const PDF = require('pdfkit');
// A4 sheet, 4 x 10 cards, same layout as the first printed vouchers.
module.exports = (vouchers, packages, s, out) => {
  const mm = 72 / 25.4, W = 47.5 * mm, H = 27.5 * mm, doc = new PDF({ size: 'A4', margin: 0, info: { Title: `Vouchers ${s.wifi}` } });
  doc.pipe(out);
  vouchers.forEach((v, i) => {
    const n = i % 40; if (i && !n) doc.addPage({ size: 'A4', margin: 0 });
    const x = 10 * mm + (n % 4) * W, y = 11 * mm + Math.floor(n / 4) * H, p = packages.get(v.profile), t = (font, size, txt, dy) => doc.font(font).fontSize(size).text(txt, x, y + dy * mm, { width: W, align: 'center', lineBreak: false });
    doc.save().lineWidth(.6).strokeColor('#999').dash(2, { space: 2 }).rect(x, y, W, H).stroke().restore().fillColor('#000');
    t('Helvetica-Bold', 9.5, s.wifi, 2.4); t('Helvetica-Bold', 10, `${p ? p.label : v.profile} - Tsh ${v.price.toLocaleString('en-US')}`, 7.2);
    t('Courier-Bold', 17, v.code, 12.4); t('Helvetica', 7, 'Unganisha WiFi, ingiza namba hii', 20); t('Helvetica', 7, `Msaada: ${s.support}`, 23);
  });
  doc.end();
};
