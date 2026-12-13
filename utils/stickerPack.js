'use strict';

// Paquete de stickers NATIVO de WhatsApp (la tarjeta "Ver paquete de stickers").
// La versión oficial de Baileys no trae esto, así que se arma igual que WhatsApp Web:
//   1. Un ZIP sin comprimir con el ícono del paquete y los stickers (nombrados por su hash).
//   2. Se cifra con AES-256-CBC + HMAC usando la clave "WhatsApp Sticker Pack Keys" y se sube como
//      media tipo "sticker-pack". La miniatura (JPEG) se cifra con la MISMA clave de media
//      pero con "WhatsApp Sticker Pack Thumbnail Keys" y se sube como "thumbnail-sticker-pack".
//   3. Se manda un stickerPackMessage con los datos de ambos archivos.
// Máximo 60 stickers por paquete (el límite de WhatsApp).

const crypto = require('crypto');
const fs = require('fs');
const fsp = require('fs/promises');
const logger = require('./logger');
const { loadBaileys } = require('./baileys');
const { makeZip } = require('./stickerStore');
const { filepathTemp } = require('./common');
const { execFfmpeg } = require('./ffmpegQueue');
const ffmpegPath = require('./ffmpegBin').resolveFfmpegPath();

const MAX_STICKERS = 60;
const UPLOAD_TIMEOUT_MS = 2 * 60 * 1000;
const ORIGIN_USER_CREATED = 2;

const ZIP_INFO = 'WhatsApp Sticker Pack Keys';
const THUMB_INFO = 'WhatsApp Sticker Pack Thumbnail Keys';
const ZIP_MMS_PATH = '/mms/sticker-pack';
const THUMB_MMS_PATH = '/mms/thumbnail-sticker-pack';

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest();
const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const isAnimatedWebp = (buf) => Buffer.isBuffer(buf) && buf.length > 16 &&
  buf.toString('ascii', 8, 12) === 'WEBP' && buf.indexOf('ANIM', 12, 'ascii') !== -1;

/** Cifrado de media de WhatsApp: devuelve { enc (cifrado + MAC), fileSha256, fileEncSha256 }. */
function encryptMedia(plain, mediaKey, info) {
  const expanded = Buffer.from(crypto.hkdfSync('sha256', mediaKey, Buffer.alloc(32), info, 112));
  const iv = expanded.subarray(0, 16);
  const cipherKey = expanded.subarray(16, 48);
  const macKey = expanded.subarray(48, 80);
  const cipher = crypto.createCipheriv('aes-256-cbc', cipherKey, iv);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  const mac = crypto.createHmac('sha256', macKey).update(iv).update(body).digest().subarray(0, 10);
  const enc = Buffer.concat([body, mac]);
  return { enc, fileSha256: sha256(plain), fileEncSha256: sha256(enc) };
}

/** Inverso de encryptMedia (se usa en las pruebas para comprobar que lo cifrado es válido). */
function decryptMedia(enc, mediaKey, info) {
  const expanded = Buffer.from(crypto.hkdfSync('sha256', mediaKey, Buffer.alloc(32), info, 112));
  const iv = expanded.subarray(0, 16);
  const body = enc.subarray(0, enc.length - 10);
  const mac = enc.subarray(enc.length - 10);
  const calc = crypto.createHmac('sha256', expanded.subarray(48, 80)).update(iv).update(body).digest().subarray(0, 10);
  if (!calc.equals(mac)) throw new Error('MAC inválido');
  const d = crypto.createDecipheriv('aes-256-cbc', expanded.subarray(16, 48), iv);
  return Buffer.concat([d.update(body), d.final()]);
}

async function uploadWithMediaConn(sock, enc, fileEncSha256, mmsPath) {
  const conn = await sock.refreshMediaConn(false);
  const token = encodeURIComponent(b64url(fileEncSha256));
  let lastErr = null;
  for (const { hostname } of conn.hosts || []) {
    try {
      const res = await fetch(`https://${hostname}${mmsPath}/${token}?auth=${encodeURIComponent(conn.auth)}&token=${token}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', Origin: 'https://web.whatsapp.com' },
        body: enc,
        signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && (data?.direct_path || data?.url)) return { directPath: data.direct_path, url: data.url };
      lastErr = new Error(`upload ${hostname}: HTTP ${res.status}`);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('no hay servidores de subida disponibles');
}

async function uploadMedia(sock, enc, fileEncSha256, mmsPath) {
  if (typeof sock.refreshMediaConn === 'function') return uploadWithMediaConn(sock, enc, fileEncSha256, mmsPath);
  // Alternativa: el subidor de Baileys, registrando antes la ruta del nuevo tipo de media.
  const b = await loadBaileys();
  const type = mmsPath.split('/').pop();
  if (b.MEDIA_PATH_MAP) b.MEDIA_PATH_MAP[type] = mmsPath;
  const tmp = filepathTemp('pack_up', '.enc');
  try {
    await fsp.writeFile(tmp, enc);
    const r = await sock.waUploadToServer(tmp, { mediaType: type, fileEncSha256B64: fileEncSha256.toString('base64'), timeoutMs: UPLOAD_TIMEOUT_MS });
    return { directPath: r.directPath, url: r.mediaUrl };
  } finally {
    fsp.unlink(tmp).catch(() => {});
  }
}

function ffmpeg(args) {
  return new Promise((resolve, reject) => {
    execFfmpeg(ffmpegPath, args, { timeout: 60000 }, (err, _o, stderr) => (err ? reject(new Error(String(stderr || err.message).slice(-200))) : resolve()));
  });
}

/** Convierte con ffmpeg la imagen de un sticker: devuelve el buffer o null si no se pudo. */
async function convertImage(webp, outExt, args) {
  const inp = filepathTemp('pack_in', '.webp');
  const out = filepathTemp('pack_out', outExt);
  try {
    await fsp.writeFile(inp, webp);
    await ffmpeg(['-hide_banner', '-loglevel', 'error', '-y', '-i', inp, '-frames:v', '1', ...args, out]);
    const buf = await fsp.readFile(out);
    return buf.length ? buf : null;
  } catch {
    return null;
  } finally {
    fsp.unlink(inp).catch(() => {});
    fsp.unlink(out).catch(() => {});
  }
}

/** Ícono del paquete (WebP chico) y miniatura (JPEG). Prueba con cada sticker hasta que uno se pueda convertir. */
async function makeCover(stickers) {
  const candidates = [...stickers.filter((s) => !s.animated), ...stickers.filter((s) => s.animated)].slice(0, 6);
  for (const s of candidates) {
    const tray = await convertImage(s.data, '.webp', ['-vf', 'scale=96:96:force_original_aspect_ratio=decrease', '-c:v', 'libwebp', '-q:v', '80']);
    const thumb = await convertImage(s.data, '.jpg', ['-vf', 'scale=252:252:force_original_aspect_ratio=decrease', '-q:v', '4']);
    if (tray && thumb) return { tray, thumb };
  }
  // Sin conversión posible: el ícono es el primer sticker y la miniatura es un cuadro liso verde.
  return { tray: stickers[0].data, thumb: await solidThumbnail() };
}

async function solidThumbnail() {
  const out = filepathTemp('pack_thumb', '.jpg');
  try {
    await ffmpeg(['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x25D366:s=252x252', '-frames:v', '1', out]);
    return await fsp.readFile(out);
  } catch {
    return null;
  } finally {
    fsp.unlink(out).catch(() => {});
  }
}

/**
 * Arma el stickerPackMessage (sin enviarlo).
 * @param {object} sock
 * @param {{ name: string, publisher: string, description?: string, caption?: string, stickers: { data: Buffer, emojis?: string[] }[] }} pack
 */
async function prepareStickerPack(sock, pack) {
  const input = (pack.stickers || []).filter((s) => Buffer.isBuffer(s.data) && s.data.length);
  if (!input.length) throw new Error('El paquete no tiene stickers.');
  if (input.length > MAX_STICKERS) throw new Error(`Un paquete admite hasta ${MAX_STICKERS} stickers.`);

  const packId = crypto.randomUUID();
  const trayName = `${packId}.webp`;
  const stickers = input.map((s) => ({ ...s, animated: isAnimatedWebp(s.data), file: `${b64url(sha256(s.data))}.webp` }));
  const { tray, thumb } = await makeCover(stickers);

  const entries = [{ name: trayName, data: tray }];
  const seen = new Set();
  for (const s of stickers) {
    if (seen.has(s.file)) continue;
    seen.add(s.file);
    entries.push({ name: s.file, data: s.data });
  }
  const zip = makeZip(entries);

  const mediaKey = crypto.randomBytes(32);
  const zipEnc = encryptMedia(zip, mediaKey, ZIP_INFO);
  const thumbEnc = thumb ? encryptMedia(thumb, mediaKey, THUMB_INFO) : null;
  const [zipUp, thumbUp] = await Promise.all([
    uploadMedia(sock, zipEnc.enc, zipEnc.fileEncSha256, ZIP_MMS_PATH),
    thumbEnc ? uploadMedia(sock, thumbEnc.enc, thumbEnc.fileEncSha256, THUMB_MMS_PATH) : null,
  ]);

  const message = {
    stickerPackId: packId,
    name: pack.name,
    publisher: pack.publisher,
    stickers: stickers.map((s) => ({
      fileName: s.file,
      isAnimated: s.animated,
      emojis: s.emojis || [],
      isLottie: false,
      mimetype: 'image/webp',
    })),
    fileLength: zip.length,
    fileSha256: zipEnc.fileSha256,
    fileEncSha256: zipEnc.fileEncSha256,
    mediaKey,
    directPath: zipUp.directPath,
    mediaKeyTimestamp: Math.floor(Date.now() / 1000),
    trayIconFileName: trayName,
    stickerPackSize: zip.length,
    stickerPackOrigin: ORIGIN_USER_CREATED,
  };
  if (pack.caption) message.caption = pack.caption;
  if (pack.description) message.packDescription = pack.description;
  if (thumbEnc && thumbUp) {
    message.thumbnailDirectPath = thumbUp.directPath;
    message.thumbnailSha256 = thumbEnc.fileSha256;
    message.thumbnailEncSha256 = thumbEnc.fileEncSha256;
  }
  return message;
}

/** Envía el paquete como tarjeta nativa de WhatsApp. */
async function sendStickerPack(sock, jid, pack) {
  const b = await loadBaileys();
  if (!b.proto?.Message?.StickerPackMessage) {
    throw new Error('Esta versión de Baileys no conoce los paquetes de stickers.');
  }
  const stickerPackMessage = await prepareStickerPack(sock, pack);
  const idFn = b.generateMessageIDV2 || b.generateMessageID;
  const messageId = typeof idFn === 'function' ? idFn(sock.user?.id) : undefined;
  await sock.relayMessage(jid, { stickerPackMessage }, messageId ? { messageId } : {});
  logger.info(`Paquete de stickers enviado a ${jid}: "${pack.name}" (${pack.stickers.length} stickers).`);
  return stickerPackMessage;
}

module.exports = { MAX_STICKERS, sendStickerPack, prepareStickerPack, encryptMedia, decryptMedia, ZIP_INFO, THUMB_INFO };
