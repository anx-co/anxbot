'use strict';

// Utilidades compartidas por los plugins nuevos (admin, descargas, imágenes, audios, difusión).

const { downloadMediaMessage } = require('./baileys');
const { unwrapMessage } = require('./common');

const MEDIA_KINDS = {
  image: 'imageMessage',
  video: 'videoMessage',
  audio: 'audioMessage',
  sticker: 'stickerMessage',
  document: 'documentMessage',
};

/** Texto después del comando: "#play hola mundo" -> "hola mundo". */
function argsOf(body) {
  return String(body || '').trim().replace(/^\S+\s*/, '').trim();
}

function commandOf(body) {
  return String(body || '').trim().split(/\s+/, 1)[0].toLowerCase();
}

function contextOf(message) {
  const m = unwrapMessage(message?.message);
  if (!m) return null;
  const inner = m.extendedTextMessage || m.imageMessage || m.videoMessage || m.documentMessage || m.audioMessage || m.stickerMessage;
  return inner?.contextInfo || null;
}

/** Mensaje citado (ya sin envoltorios) o null. */
function quotedOf(message) {
  const ctx = contextOf(message);
  const q = unwrapMessage(ctx?.quotedMessage);
  return q ? { ctx, message: q } : null;
}

function quotedText(message) {
  const q = quotedOf(message)?.message;
  if (!q) return '';
  return (q.conversation || q.extendedTextMessage?.text || q.imageMessage?.caption || q.videoMessage?.caption || '').trim();
}

/**
 * Busca un adjunto del tipo pedido en el mensaje mismo o en el que responde.
 * @param {string[]} kinds ej. ['image', 'video']
 * @returns {{ kind: string, target: object } | null} target sirve para downloadMediaMessage
 */
function findMedia(message, kinds) {
  const own = unwrapMessage(message?.message);
  if (own) {
    for (const kind of kinds) if (own[MEDIA_KINDS[kind]]) return { kind, target: { key: message.key, message: own } };
  }
  const q = quotedOf(message);
  if (q) {
    for (const kind of kinds) {
      if (q.message[MEDIA_KINDS[kind]]) {
        return {
          kind,
          target: {
            key: { remoteJid: message.key.remoteJid, id: q.ctx.stanzaId, fromMe: false, participant: q.ctx.participant },
            message: q.message,
          },
        };
      }
    }
  }
  return null;
}

const downloadMedia = (target) => downloadMediaMessage(target, 'buffer', {});

const digits = (jid) => String(jid || '').split('@')[0].split(':')[0].replace(/\D/g, '');

/** Cola simple: como mucho `max` trabajos pesados a la vez (descargas, conversiones). */
function createLimiter(max) {
  let active = 0;
  const waiting = [];
  const next = () => {
    if (active >= max || !waiting.length) return;
    active++;
    const { fn, resolve, reject } = waiting.shift();
    fn().then(resolve, reject).finally(() => { active--; next(); });
  };
  return (fn) => new Promise((resolve, reject) => { waiting.push({ fn, resolve, reject }); next(); });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = {
  argsOf, commandOf, contextOf, quotedOf, quotedText, findMedia, downloadMedia, digits, createLimiter, sleep,
};
