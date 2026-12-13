'use strict';

/**
 * #swebp — convierte un archivo .webp enviado COMO DOCUMENTO en sticker.
 *
 * Uso:
 *   • Envía el .webp como documento con "#swebp" de pie de foto, o
 *   • Responde al documento .webp con "#swebp".
 *
 * Si el webp es animado, el sticker sale animado (conserva fotogramas y tiempos).
 * Si es estático, sale como sticker normal.
 *
 * Nota técnica: ffmpeg NO sabe leer webp animados, por eso los fotogramas se leen con
 * node-webpmux, se recomponen (mezcla/disposición) y solo después pasan por ffmpeg.
 */

const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');
const webp = require('node-webpmux');
const logger = require('../utils/logger');
const { getSetting, stickerSeconds } = require('../config/settings');
const { downloadContentFromMessage } = require('../utils/baileys');
const { sendReaction, getMessageContent, unwrapMessage, filepathTemp } = require('../utils/common');
const { FfmpegBusyError, hasPriority, withQueueNotice, execFfmpeg } = require('../utils/ffmpegQueue');
const { resolveFfmpegPath } = require('../utils/ffmpegBin');

const STICKER_SIZE = 512;
const MAX_FILE_SIZE = 15 * 1024 * 1024;            // peso máximo del .webp que se acepta
const MAX_PIXELS = 4096 * 4096;                    // lienzo máximo del webp de entrada
const MAX_RAW_BYTES = 600 * 1024 * 1024;           // tope de fotogramas decodificados en disco
const DOWNLOAD_TIMEOUT = 3 * 60 * 1000;
const FFMPEG_TIMEOUT = 2 * 60 * 1000;
const MAX_JOBS = 20;
const MIN_DELAY_MS = 20;
const TARGET_ANIMATED = (Number(process.env.STICKER_MAX_KB) || 1000) * 1024;
const TARGET_STATIC = 280 * 1024;
const PACK_NAME = 'BOT ANX CO';
const DEFAULT_PUBLISHER = 'ANX CO';

const EXIF_HEADER = Buffer.from([
  0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57,
  0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00,
]);

const BASE_FILTER =
  `scale=w=${STICKER_SIZE}:h=${STICKER_SIZE}:force_original_aspect_ratio=decrease:flags=lanczos,format=rgba,` +
  `pad=width=${STICKER_SIZE}:height=${STICKER_SIZE}:x=(${STICKER_SIZE}-iw)/2:y=(${STICKER_SIZE}-ih)/2:color=0x00000000`;

const STATIC_QUALITY = [80, 60, 40, 25];
// Del más bonito al más liviano: step = se queda con 1 de cada N fotogramas (suma sus tiempos).
const ANIM_LEVELS = [
  { step: 1, q: 70 }, { step: 1, q: 50 }, { step: 1, q: 35 }, { step: 1, q: 20 },
  { step: 2, q: 50 }, { step: 2, q: 30 }, { step: 2, q: 15 },
  { step: 3, q: 25 }, { step: 3, q: 10 }, { step: 4, q: 10 },
];

let activeJobs = 0;
let libReady = null;

const userError = (msg) => Object.assign(new Error(msg), { userMsg: msg });

// ───────────────────────── lectura del mensaje ─────────────────────────

function getQuoted(m) {
  for (const v of Object.values(m || {})) {
    const quoted = v?.contextInfo?.quotedMessage;
    if (quoted) return unwrapMessage(quoted);
  }
  return null;
}

function webpFrom(m) {
  if (!m) return null;
  const doc = m.documentMessage;
  if (doc) {
    const mime = (doc.mimetype || '').split(';')[0].trim().toLowerCase();
    const name = String(doc.fileName || doc.title || '').toLowerCase();
    if (mime === 'image/webp' || name.endsWith('.webp')) return { content: doc, type: 'document' };
    return { notWebp: true };
  }
  const img = m.imageMessage;
  if (img && (img.mimetype || '').toLowerCase().startsWith('image/webp')) return { content: img, type: 'image' };
  return null;
}

function findWebp(message) {
  const own = unwrapMessage(message.message);
  return webpFrom(own) || webpFrom(getQuoted(own));
}

async function downloadLimited(content, type) {
  let stream = null;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      stream?.destroy();
      reject(new Error('download timeout'));
    }, DOWNLOAD_TIMEOUT);
  });
  const read = (async () => {
    stream = await downloadContentFromMessage(content, type);
    const chunks = [];
    let total = 0;
    for await (const chunk of stream) {
      total += chunk.length;
      if (total > MAX_FILE_SIZE) {
        stream.destroy();
        throw userError(`El archivo pesa demasiado. Máximo ${MAX_FILE_SIZE / 1048576}MB.`);
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  })();
  read.catch(() => {});
  try {
    return await Promise.race([read, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const isWebp = (b) => b?.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP';

// ───────────────────────── ffmpeg ─────────────────────────

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    execFfmpeg(resolveFfmpegPath(), ['-hide_banner', '-v', 'error', '-y', ...args],
      { timeout: FFMPEG_TIMEOUT, maxBuffer: 1024 * 1024 }, (err, _out, stderr) => {
        if (!err) return resolve();
        if (err instanceof FfmpegBusyError) return reject(err);
        if (err.killed) return reject(new Error('ffmpeg timeout'));
        reject(new Error(`ffmpeg: ${String(stderr || err.message).trim().slice(-300)}`));
      });
  });
}

const rmQuiet = (p) => fsp.unlink(p).catch(() => {});

// ───────────────────────── metadatos del sticker ─────────────────────────

async function addExif(buffer, creatorName) {
  try {
    const json = Buffer.from(JSON.stringify({
      'sticker-pack-id': crypto.randomBytes(32).toString('hex'),
      'sticker-pack-name': getSetting('packName') || PACK_NAME,
      'sticker-pack-publisher': getSetting('packAuthor') ?? (creatorName ? ` ${creatorName}` : DEFAULT_PUBLISHER),
      emojis: ['🎭'],
    }), 'utf8');
    const exif = Buffer.concat([EXIF_HEADER, json]);
    exif.writeUInt32LE(json.length, 14);
    const img = new webp.Image();
    await img.load(buffer);
    img.exif = exif;
    return await img.save(null);
  } catch (e) {
    logger.error(`[#swebp] Error agregando EXIF: ${e.message}`);
    return buffer;
  }
}

/** node-webpmux no marca "tiene transparencia" en webps animados: se activa el bit a mano en la cabecera VP8X. */
function markAlpha(buffer) {
  if (buffer.length > 21 && buffer.toString('ascii', 12, 16) === 'VP8X') buffer[20] |= 0x10;
  return buffer;
}

// ───────────────────────── decodificación de fotogramas ─────────────────────────

/**
 * Compone los fotogramas del webp animado (respetando mezcla y disposición) y los deja,
 * ya completos, en un archivo rgba crudo. Devuelve los tiempos de cada fotograma.
 */
async function decodeAnimation(img, maxMs) {
  const W = img.width;
  const H = img.height;
  const frames = img.frames;
  const frameBytes = W * H * 4;
  const keepEvery = Math.max(1, Math.ceil((frames.length * frameBytes) / MAX_RAW_BYTES));
  const canvas = Buffer.alloc(frameBytes);
  const rawPath = filepathTemp('swebp_raw', '.rgba');
  const fd = fs.openSync(rawPath, 'w');
  const delays = [];
  let elapsed = 0;
  let prev = null;

  try {
    for (let i = 0; i < frames.length; i++) {
      const fr = frames[i];
      if (prev?.dispose) clearRect(canvas, W, prev);
      const data = await img.getFrameData(i);
      const rect = { x: (fr.x || 0) * 2, y: (fr.y || 0) * 2, w: fr.width, h: fr.height };
      blit(canvas, W, H, data, rect, fr.blend !== false);
      prev = { ...rect, dispose: !!fr.dispose };

      const delay = Math.max(Number(fr.delay) || 0, MIN_DELAY_MS);
      if (i % keepEvery === 0) {
        fs.writeSync(fd, canvas);
        delays.push(delay);
      } else {
        delays[delays.length - 1] += delay;
      }
      elapsed += delay;
      if (elapsed >= maxMs) break;
    }
  } catch (e) {
    fs.closeSync(fd);
    await rmQuiet(rawPath);
    throw e;
  }
  fs.closeSync(fd);
  return { rawPath, W, H, delays, loops: img.anim?.loops ?? 0, trimmed: elapsed >= maxMs && delays.length < frames.length };
}

function clearRect(canvas, W, r) {
  for (let y = 0; y < r.h; y++) {
    const start = ((r.y + y) * W + r.x) * 4;
    canvas.fill(0, start, start + r.w * 4);
  }
}

function blit(canvas, W, H, data, r, blend) {
  const w = Math.min(r.w, W - r.x);
  const h = Math.min(r.h, H - r.y);
  for (let y = 0; y < h; y++) {
    let s = y * r.w * 4;
    let d = ((r.y + y) * W + r.x) * 4;
    for (let x = 0; x < w; x++, s += 4, d += 4) {
      const sa = data[s + 3];
      if (!blend || sa === 255) {
        canvas[d] = data[s]; canvas[d + 1] = data[s + 1]; canvas[d + 2] = data[s + 2]; canvas[d + 3] = sa;
        continue;
      }
      if (sa === 0) continue;
      const da = canvas[d + 3];
      if (da === 0) {
        canvas[d] = data[s]; canvas[d + 1] = data[s + 1]; canvas[d + 2] = data[s + 2]; canvas[d + 3] = sa;
        continue;
      }
      const a = sa / 255;
      const b = (da / 255) * (1 - a);
      const out = a + b;
      canvas[d] = Math.round((data[s] * a + canvas[d] * b) / out);
      canvas[d + 1] = Math.round((data[s + 1] * a + canvas[d + 1] * b) / out);
      canvas[d + 2] = Math.round((data[s + 2] * a + canvas[d + 2] * b) / out);
      canvas[d + 3] = Math.round(out * 255);
    }
  }
}

// ───────────────────────── codificación ─────────────────────────

async function encodeStatic(rawPath, W, H) {
  const out = filepathTemp('swebp_out', '.webp');
  let best = null;
  try {
    for (const q of STATIC_QUALITY) {
      await runFfmpeg([
        '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-i', rawPath,
        '-vf', BASE_FILTER, '-frames:v', '1',
        '-c:v', 'libwebp', '-q:v', String(q), '-compression_level', '6', '-pix_fmt', 'yuva420p', '-f', 'webp', out,
      ]);
      const buf = await fsp.readFile(out);
      if (buf.length <= TARGET_STATIC) return buf;
      if (!best || buf.length < best.length) best = buf;
    }
    return best;
  } finally {
    await rmQuiet(out);
  }
}

async function encodeAnimation({ rawPath, W, H, delays, loops }) {
  const prefix = filepathTemp('swebp_fr', '');
  const name = (i) => `${prefix}_${String(i).padStart(5, '0')}.webp`;
  const cleanup = () => Promise.all(Array.from({ length: delays.length + 1 }, (_, i) => rmQuiet(name(i))));

  // Genera todos los fotogramas de un nivel y estima el peso final del webp animado.
  async function render({ step, q }) {
    await cleanup();
    const filter = (step > 1 ? `select='not(mod(n\\,${step}))',` : '') + BASE_FILTER;
    await runFfmpeg([
      '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-framerate', '25', '-i', rawPath,
      '-vf', filter, '-c:v', 'libwebp', '-lossless', '0', '-q:v', String(q), '-compression_level', '4',
      '-pix_fmt', 'yuva420p', '-fps_mode', 'passthrough', '-f', 'image2', '-start_number', '0',
      `${prefix}_%05d.webp`,
    ]);
    const levelDelays = [];
    for (let i = 0; i < delays.length; i += step) levelDelays.push(delays.slice(i, i + step).reduce((x, y) => x + y, 0));
    const files = levelDelays.map((_, i) => name(i)).filter((f) => fs.existsSync(f));
    if (!files.length) throw new Error('ffmpeg no generó fotogramas');
    const sizes = await Promise.all(files.map(async (f) => (await fsp.stat(f)).size));
    return { step, q, files, levelDelays: levelDelays.slice(0, files.length), estimate: sizes.reduce((x, y) => x + y, 0) + files.length * 60 };
  }

  try {
    let best = null;
    let last = null;
    for (const level of ANIM_LEVELS) {
      if (level.step > 1 && delays.length < 4) break;
      last = await render(level);
      if (!best || last.estimate < best.estimate) best = last;
      if (last.estimate <= TARGET_ANIMATED) { best = last; break; }
    }
    if (best !== last) best = await render(best);   // el mejor no fue el último intento: se regenera

    const frames = [];
    for (let i = 0; i < best.files.length; i++) {
      frames.push(await webp.Image.generateFrame({
        buffer: await fsp.readFile(best.files[i]), x: 0, y: 0, delay: best.levelDelays[i], blend: false, dispose: false,
      }));
    }
    const out = await webp.Image.save(null, {
      width: STICKER_SIZE, height: STICKER_SIZE, frames, loops, bgColor: [0, 0, 0, 0], exif: false,
    });
    logger.info(`[#swebp] Animado: ${frames.length} fotogramas, step=${best.step} q=${best.q}, ${(out.length / 1024).toFixed(0)}KB`);
    return out;
  } finally {
    await cleanup();
  }
}

// ───────────────────────── conversión principal ─────────────────────────

/**
 * @param {Buffer} buffer contenido del .webp
 * @returns {{ sticker: Buffer, animated: boolean, trimmed: boolean, kept: boolean }}
 */
async function convertWebp(buffer, { maxSeconds = 12, creatorName = '' } = {}) {
  if (!isWebp(buffer)) throw userError('Ese archivo no es un WebP válido.');

  libReady ||= webp.Image.initLib();
  await libReady;

  const img = new webp.Image();
  try {
    await img.load(buffer);
  } catch {
    throw userError('No se pudo leer ese WebP. Puede estar dañado.');
  }
  const W = img.width;
  const H = img.height;
  if (!W || !H || W * H > MAX_PIXELS) throw userError('Ese WebP es demasiado grande (máximo 4096x4096).');

  const maxMs = maxSeconds * 1000;
  const animated = !!img.hasAnim && (img.frames?.length || 0) > 1;
  const totalMs = animated ? img.frames.reduce((a, f) => a + Math.max(Number(f.delay) || 0, MIN_DELAY_MS), 0) : 0;

  // Camino rápido: ya es un sticker 512x512 de buen peso → solo se le ponen los metadatos del bot.
  const fits = animated ? buffer.length <= TARGET_ANIMATED && totalMs <= maxMs + 200 : buffer.length <= TARGET_STATIC;
  if (W === STICKER_SIZE && H === STICKER_SIZE && fits) {
    const kept = await addExif(buffer, creatorName);
    return { sticker: animated ? markAlpha(kept) : kept, animated, trimmed: false, kept: true };
  }

  if (!animated) {
    let raw;
    let dims = { W, H };
    let tmp = null;
    try {
      if (img.hasAnim) {                       // webp "animado" con un solo fotograma
        const one = await decodeAnimation(img, maxMs);
        raw = one.rawPath;
        tmp = one.rawPath;
      } else {
        raw = filepathTemp('swebp_raw', '.rgba');
        tmp = raw;
        await fsp.writeFile(raw, Buffer.from(await img.getImageData()));
      }
      const out = await encodeStatic(raw, dims.W, dims.H);
      return { sticker: await addExif(out, creatorName), animated: false, trimmed: false, kept: false };
    } finally {
      if (tmp) await rmQuiet(tmp);
    }
  }

  const decoded = await decodeAnimation(img, maxMs);
  try {
    const out = await encodeAnimation(decoded);
    return { sticker: markAlpha(await addExif(out, creatorName)), animated: true, trimmed: decoded.trimmed, kept: false };
  } finally {
    await rmQuiet(decoded.rawPath);
  }
}

// ───────────────────────── comando ─────────────────────────

function errorText(error) {
  if (error.userMsg) return error.userMsg;
  const msg = String(error.message || '').toLowerCase();
  if (msg.includes('timeout')) return 'El proceso tardó demasiado.';
  if (msg.includes('ffmpeg')) return 'No se pudo convertir ese WebP.';
  return 'Error al convertir el WebP en sticker.';
}

const handler = async (message, sock, reply, _isGroup, _body, owner = false) => {
  const jid = message.key.remoteJid;
  const senderId = (message.key.participant || jid).replace(/:\d+@/, '@');
  const creatorName = message.pushName || senderId.split('@')[0];

  const fail = async (text) => {
    await sendReaction(sock, message, '❌');
    return reply(text);
  };

  const found = findWebp(message);
  if (!found) {
    return fail('Envía un archivo .webp como *documento* con "#swebp" de pie de foto, o responde al documento con "#swebp".');
  }
  if (found.notWebp) return fail('Ese documento no es un .webp. Para otros formatos usa #s.');

  const declared = Number(found.content.fileLength) || 0;
  if (declared > MAX_FILE_SIZE) return fail(`El archivo pesa ${(declared / 1048576).toFixed(1)}MB. Máximo ${MAX_FILE_SIZE / 1048576}MB.`);

  if (activeJobs >= MAX_JOBS && !hasPriority()) return sendReaction(sock, message, '🕐');
  activeJobs++;
  try {
    await sendReaction(sock, message, '⏳');
    const buffer = await downloadLimited(found.content, found.type);
    const result = await withQueueNotice(
      (ahead) => reply(`Hay ${ahead} ${ahead === 1 ? 'archivo' : 'archivos'} antes que el tuyo. Tu sticker sale en un momento.`),
      () => convertWebp(buffer, { maxSeconds: stickerSeconds(owner), creatorName }),
    );
    logger.info(`En ${jid.endsWith('@g.us') ? 'grupo' : 'privado'}: #swebp → sticker ${result.animated ? 'animado' : 'estático'}${result.kept ? ' (sin recomprimir)' : ''}`);
    await Promise.all([
      sock.sendMessage(jid, { sticker: result.sticker, secureMetaServiceLabel: true }, { quoted: message }),
      sendReaction(sock, message, '✅'),
    ]);
    if (result.trimmed) await reply(`La animación era más larga que el límite (${stickerSeconds(owner)} s): usé solo el inicio.`);
  } catch (error) {
    if (error instanceof FfmpegBusyError) return sendReaction(sock, message, '🕐');
    logger.error(`Error en #swebp: ${error?.stack || error}`);
    await fail(errorText(error));
  } finally {
    activeJobs--;
  }
};

module.exports = { command: '#swebp', aliases: ['#webp2s', '#stickerwebp'], handler, convertWebp };
