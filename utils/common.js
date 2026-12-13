const fs = require('fs');
const path = require('path');

async function sendReaction(sock, message, emoji) {
  try {
    await sock.sendMessage(message.key.remoteJid, {
      react: { text: emoji, key: message.key },
    });
  } catch {}
}

function unwrapOnce(m) {
  return (
    m.ephemeralMessage?.message ||
    m.viewOnceMessage?.message ||
    m.viewOnceMessageV2?.message ||
    m.viewOnceMessageV2Extension?.message ||
    m.documentWithCaptionMessage?.message ||
    m.editedMessage?.message ||
    m.associatedChildMessage?.message ||
    m.groupStatusMessage?.message ||
    m.groupStatusMessageV2?.message ||
    m.botInvokeMessage?.message ||
    m.lottieStickerMessage?.message
  );
}

function unwrapMessage(m) {
  for (let i = 0; i < 5 && m; i++) {
    const inner = unwrapOnce(m);
    if (!inner) break;
    m = inner;
  }
  return m;
}

const MEDIA_ALBUM = 1;
const MEDIA_KEYS = ['imageMessage', 'videoMessage'];

function isDualUploadCopy(message) {
  let m = message?.message;
  for (let i = 0; i < 6 && m; i++) {
    const assoc = m.messageContextInfo?.messageAssociation;
    if (assoc?.parentMessageKey?.id && assoc.associationType !== MEDIA_ALBUM) return true;
    for (const k of MEDIA_KEYS) {
      const paired = Number(m[k]?.contextInfo?.pairedMediaType);
      if (paired > 0 && paired % 2 === 0) return true;
    }
    m = unwrapOnce(m);
  }
  return false;
}

function getMessageContent(message) {
  const m = unwrapMessage(message?.message);
  if (!m) return '';

  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.documentMessage?.caption ||
    ''
  ).trim();
}

function filepathTemp(prefix, ext = '.tmp') {
  const name = `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2)}${ext}`;
  const dir = path.join(__dirname, '..', 'temp');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, name);
}

module.exports = { sendReaction, getMessageContent, unwrapMessage, isDualUploadCopy, filepathTemp };
