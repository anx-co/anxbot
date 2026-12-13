'use strict';

// Lista de TODOS los grupos del bot, siempre disponible.
// - Se precarga al conectar y se mantiene al día con los eventos de WhatsApp.
// - Reintenta si WhatsApp devuelve la lista vacía y, si falla, usa la última lista buena.
// Antes, .tx dependía de que alguien hubiera abierto #listgrupos antes: ya no.

const logger = require('./logger');

const TTL_MS = 3 * 60 * 1000;
const state = new WeakMap();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function stateOf(sock) {
  let st = state.get(sock);
  if (!st) {
    st = { list: null, ts: 0, stale: false, inflight: null };
    state.set(sock, st);
  }
  return st;
}

/** Engancha los eventos que dejan la lista desactualizada (grupos nuevos, cambios, entradas/salidas). */
function attach(sock) {
  if (!sock || state.has(sock)) return;
  const st = stateOf(sock);
  const touch = () => { st.stale = true; };
  sock.ev.on('groups.upsert', touch);
  sock.ev.on('groups.update', touch);
  sock.ev.on('group-participants.update', touch);
}

async function fetchOnce(sock) {
  const res = await sock.groupFetchAllParticipating();
  return Object.values(res || {}).filter((g) => g?.id);
}

async function load(sock, st) {
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const list = await fetchOnce(sock);
      // Lista vacía justo después de conectar: WhatsApp aún no entrega los grupos. Reintenta.
      if (!list.length && attempt < 2) { await sleep(2000 * (attempt + 1)); continue; }
      st.list = list;
      st.ts = Date.now();
      st.stale = false;
      return list;
    } catch (e) {
      lastErr = e;
      if (attempt < 2) await sleep(2000 * (attempt + 1));
    }
  }
  if (st.list) {
    logger.warn(`No pude refrescar los grupos (${lastErr?.message || 'sin detalle'}); uso la última lista.`);
    return st.list;
  }
  throw lastErr || new Error('No se pudo leer la lista de grupos');
}

/** @returns {Promise<object[]>} grupos del bot ({ id, subject, participants, announce... }) */
async function getAllGroups(sock, { force = false } = {}) {
  attach(sock);
  const st = stateOf(sock);
  const fresh = st.list && !st.stale && Date.now() - st.ts < TTL_MS;
  if (fresh && !force) return st.list;
  if (!st.inflight) st.inflight = load(sock, st).finally(() => { st.inflight = null; });
  return st.inflight;
}

/** Llamar al conectar: deja la lista lista antes de que alguien la pida. */
function prefetch(sock) {
  attach(sock);
  const t = setTimeout(() => getAllGroups(sock, { force: true }).catch((e) => logger.warn(`Precarga de grupos falló: ${e.message}`)), 4000);
  t.unref?.();
}

module.exports = { getAllGroups, prefetch, attach };
