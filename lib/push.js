// Phone notifications through the browser's own push service. Keys are made on first use and kept in the database.
const wp = require('web-push');
exports.newKeys = () => wp.generateVAPIDKeys();
// Sends to every phone. Returns { sent, failed, gone } where gone lists phones that turned alerts off.
exports.send = async (push, msg, contact) => {
  const r = { sent: 0, failed: 0, gone: [] };
  await Promise.all(push.subs.map(async s => {
    try {
      await wp.sendNotification({ endpoint: s.endpoint, keys: s.keys }, JSON.stringify(msg), { vapidDetails: { subject: contact, publicKey: push.publicKey, privateKey: push.privateKey }, TTL: 43200, urgency: 'high', timeout: 15000 });
      r.sent++;
    } catch (e) { if (e.statusCode === 404 || e.statusCode === 410) r.gone.push(s.endpoint); else { r.failed++; console.error('alert not delivered:', e.statusCode || e.message); } }
  }));
  return r;
};
