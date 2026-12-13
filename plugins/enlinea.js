'use strict';

/**
 * Siempre "En línea": mientras el bot esté conectado, su número aparece "en línea" en los chats
 * de otras personas, como un contacto normal.
 *
 * Funciona solo, sin comando. Al cargarse (arranque del bot) deja un temporizador que:
 *   • al conectar (o reconectar) marca presencia "available" de inmediato, y
 *   • la renueva cada 30 s, porque WhatsApp la deja caer si no se refresca.
 *
 * Solo dueños (opcional):  #enlinea off  /  #enlinea on  /  #enlinea  (estado)
 * Se guarda en config/settings.json (enLinea). Por defecto está ENCENDIDO.
 * Solo afecta al bot principal, no a los subbots (son WhatsApp de otras personas).
 */

const logger = require('../utils/logger');
const { argsOf } = require('../utils/extra');
const { getSetting, setSetting } = require('../config/settings');

const TICK_MS = 5 * 1000;
const REFRESH_MS = 30 * 1000;

const st = global.__enLinea || (global.__enLinea = { timer: null, lastSock: null, lastAt: 0, warned: false });

const enabled = () => getSetting('enLinea') !== false;

async function tick() {
  if (!enabled()) return;
  const sock = global.__bot?.getSock?.('main');   // null mientras no esté conectado
  if (!sock || typeof sock.sendPresenceUpdate !== 'function') return;
  const now = Date.now();
  if (sock === st.lastSock && now - st.lastAt < REFRESH_MS) return;
  try {
    await sock.sendPresenceUpdate('available');
    st.lastSock = sock;
    st.lastAt = now;
    st.warned = false;
  } catch (e) {
    if (!st.warned) {
      st.warned = true;
      logger.warn(`[enlinea] No pude marcar "en línea": ${e?.message || e}`);
    }
  }
}

function install() {
  clearInterval(st.timer);
  st.timer = setInterval(() => { tick().catch(() => {}); }, TICK_MS);
  st.timer.unref?.();
}

const handler = async (_message, _sock, reply, _isGroup, body) => {
  const arg = argsOf(body).toLowerCase();
  const main = global.__bot?.getSock?.('main');

  if (arg === 'on' || arg === 'off') {
    const on = arg === 'on';
    setSetting('enLinea', on);
    st.lastSock = null;
    if (main) {
      try { await main.sendPresenceUpdate(on ? 'available' : 'unavailable'); } catch {}
    }
    return reply(on
      ? 'Listo, el bot se mantiene *en línea* mientras esté encendido.'
      : 'Listo, el bot ya no se marca en línea.');
  }
  return reply(`Modo "siempre en línea": *${enabled() ? 'ACTIVO' : 'apagado'}*\nUsa "#enlinea on" o "#enlinea off".`);
};

install();

module.exports = { command: '#enlinea', aliases: ['#online'], ownerOnly: true, handler, _tick: tick, _st: st };
