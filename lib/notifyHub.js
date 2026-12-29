// lib/notifyHub.js
const clients = new Map(); // uid => Set(res)

function addClient(uid, res){
  const key = String(uid);
  if (!clients.has(key)) clients.set(key, new Set());
  clients.get(key).add(res);
  res.on('close', () => {
    const set = clients.get(key);
    if (!set) return;
    set.delete(res);
    if (set.size === 0) clients.delete(key);
  });
}

function sendTo(uid, event, payload){
  const set = clients.get(String(uid));
  if (!set) return;
  const msg = `event: ${event}\ndata: ${JSON.stringify(payload||{})}\n\n`;
  for (const res of set) res.write(msg);
}

function sendToMany(uids, event, payload){
  for (const uid of uids||[]) sendTo(uid, event, payload);
}

function broadcast(event, payload){
  const msg = `event: ${event}\ndata: ${JSON.stringify(payload||{})}\n\n`;
  for (const set of clients.values()){
    for (const res of set) res.write(msg);
  }
}

// keep-alive ping
setInterval(() => {
  for (const set of clients.values()){
    for (const res of set) res.write(`event: ping\ndata: {}\n\n`);
  }
}, 25000).unref();

module.exports = { addClient, sendTo, sendToMany, broadcast };
