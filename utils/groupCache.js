const TTL = 5 * 60 * 1000;

const sockets = new WeakMap();
let activeSocket;

function getCachedGroupMetadata(jid, sock = activeSocket) {
  const cache = sockets.get(sock)?.cache;
  const e = cache?.get(jid);
  if (e && Date.now() - e.ts < TTL) return e.data;
  if (e) cache.delete(jid);
  return undefined;
}

async function fetchMetadata(jid, sock) {
  const cached = getCachedGroupMetadata(jid, sock);
  if (cached) return cached;
  const { cache, inflight, fetchFresh } = sockets.get(sock);
  if (inflight.has(jid)) return inflight.get(jid);

  const p = fetchFresh(jid)
    .then(data => {
      if (data?.participants && inflight.get(jid) === p) cache.set(jid, { data, ts: Date.now() });
      return data;
    })
    .finally(() => {
      if (inflight.get(jid) === p) inflight.delete(jid);
    });
  inflight.set(jid, p);
  return p;
}

async function cachedGroupMetadata(jid, sock = activeSocket) {
  try { return await fetchMetadata(jid, sock); } catch { return undefined; }
}

function installGroupCache(sock) {
  if (!sock || sockets.has(sock)) return sock;
  const cache = new Map();
  const inflight = new Map();
  sockets.set(sock, { cache, inflight, fetchFresh: sock.groupMetadata.bind(sock) });
  activeSocket = sock;
  sock.groupMetadata = jid => fetchMetadata(jid, sock);

  const invalidate = jid => {
    cache.delete(jid);
    inflight.delete(jid);
  };

  sock.ev.on('group-participants.update', ({ id }) => invalidate(id));
  sock.ev.on('groups.update', updates => { for (const u of updates || []) invalidate(u.id); });
  sock.ev.on('groups.upsert', groups => {
    for (const g of groups || []) {
      if (g?.id && g.participants) {
        inflight.delete(g.id);
        cache.set(g.id, { data: g, ts: Date.now() });
      }
    }
  });

  return sock;
}

module.exports = { installGroupCache, cachedGroupMetadata, getCachedGroupMetadata };
