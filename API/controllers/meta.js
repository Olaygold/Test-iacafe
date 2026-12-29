
// /API/controllers/meta.js
exports.ping = (_req, res) => res.json({ success:true, pong:true, time:new Date().toISOString() });
exports.whoami = (req, res) => res.json({ success:true, data:{ uid:req.api.uid, scopes:req.api.scopes, ip:req.api.ip }});
