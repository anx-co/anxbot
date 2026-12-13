const fs = require('fs');
const webpmux = require('node-webpmux');
const { downloadMediaMessage, downloadContentFromMessage } = require('../utils/baileys');
const { sendReaction, filepathTemp, unwrapMessage } = require('../utils/common');
const { execFfmpeg, FfmpegBusyError } = require('../utils/ffmpegQueue');
const ffmpegPath = require('../utils/ffmpegBin').resolveFfmpegPath();
const logger = require('../utils/logger');
const { findSoundStickerAudio } = require('../utils/soundSticker');

const MIN_STEP = 20;
const STATIC_STEP = 100;
const STATIC_MS = 1000;
const DEFAULT_AUDIO_MS = 10000;
const MAX_MS = 30000;

function getStickerTarget(message) {
  const m = unwrapMessage(message.message);
  if (!m) return null;

  if (m.stickerMessage) return { key: message.key, message: m };

  const ctx = m.extendedTextMessage?.contextInfo;
  const quoted = unwrapMessage(ctx?.quotedMessage);
  if (quoted?.stickerMessage) {
    return {
      key: {
        remoteJid: message.key.remoteJid,
        id: ctx.stanzaId,
        fromMe: false,
        participant: ctx.participant,
      },
      message: quoted,
    };
  }
  return null;
}

function stickerAudioMessage(target) {
  const audioMsg = target.message.stickerMessage.audioMessage || findSoundStickerAudio(target.key.id);
  return audioMsg?.mediaKey ? audioMsg : null;
}

async function downloadAudio(audioMsg) {
  try {
    const stream = await downloadContentFromMessage(audioMsg, 'audio');
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    const buf = Buffer.concat(chunks);
    return buf.length ? buf : null;
  } catch (err) {
    logger.warn('[#tomp4] No se pudo bajar el audio del sticker: ' + err.message);
    return null;
  }
}

const isWebp = (b) => b?.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP';

let libReady;

async function loadSticker(buffer) {
  libReady ||= webpmux.Image.initLib();
  await libReady;
  const img = new webpmux.Image();
  await img.load(buffer);
  return img;
}

const gcd = (a, b) => (b ? gcd(b, a % b) : a);
const frameDelay = (d) => (d > 10 ? d : 100);

function frameStep(img) {
  if (!img.hasAnim) return STATIC_STEP;
  return Math.max(MIN_STEP, img.frames.map((f) => frameDelay(f.delay)).reduce(gcd));
}

function drawFrame(canvas, cw, ch, rgba, fx, fy, fw, fh, blend) {
  const w = Math.min(fw, cw - fx);
  const h = Math.min(fh, ch - fy);
  for (let y = 0; y < h; y++) {
    let s = y * fw * 4;
    let d = ((fy + y) * cw + fx) * 4;
    for (let x = 0; x < w; x++, s += 4, d += 4) {
      const sa = rgba[s + 3];
      if (!blend || sa === 255) {
        canvas[d] = rgba[s];
        canvas[d + 1] = rgba[s + 1];
        canvas[d + 2] = rgba[s + 2];
        canvas[d + 3] = sa;
        continue;
      }
      if (sa === 0) continue;
      const da = (canvas[d + 3] * (255 - sa)) / 255;
      const oa = sa + da;
      canvas[d] = (rgba[s] * sa + canvas[d] * da) / oa;
      canvas[d + 1] = (rgba[s + 1] * sa + canvas[d + 1] * da) / oa;
      canvas[d + 2] = (rgba[s + 2] * sa + canvas[d + 2] * da) / oa;
      canvas[d + 3] = oa;
    }
  }
}

function clearRect(canvas, cw, ch, fx, fy, fw, fh) {
  const w = Math.min(fw, cw - fx);
  const h = Math.min(fh, ch - fy);
  for (let y = 0; y < h; y++) {
    const d = ((fy + y) * cw + fx) * 4;
    canvas.fill(0, d, d + w * 4);
  }
}

function flatten(rgba, pixels) {
  const out = new Uint8ClampedArray(pixels * 3);
  for (let i = 0, j = 0; i < pixels * 4; i += 4, j += 3) {
    const a = rgba[i + 3];
    out[j] = (rgba[i] * a) / 255;
    out[j + 1] = (rgba[i + 1] * a) / 255;
    out[j + 2] = (rgba[i + 2] * a) / 255;
  }
  return Buffer.from(out.buffer);
}

function makeWriter(stream) {
  let closed = false;
  stream.on('error', () => { closed = true; });
  stream.on('close', () => { closed = true; });
  return {
    get closed() { return closed; },
    async write(buf) {
      if (closed || stream.write(buf)) return;
      await new Promise((resolve) => {
        const done = () => {
          stream.off('drain', done);
          stream.off('close', done);
          resolve();
        };
        stream.on('drain', done);
        stream.on('close', done);
      });
    },
    end() {
      if (!closed) stream.end();
    },
  };
}

async function pipeFrames(img, writer, step, minMs) {
  const W = img.width;
  const H = img.height;
  const pixels = W * H;

  if (!img.hasAnim) {
    const frame = flatten(await img.getImageData(), pixels);
    const count = Math.ceil(Math.max(minMs, STATIC_MS) / step);
    for (let i = 0; i < count && !writer.closed; i++) await writer.write(frame);
    return;
  }

  let elapsed = 0;
  do {
    const canvas = new Uint8ClampedArray(pixels * 4);
    for (let i = 0; i < img.frames.length; i++) {
      if (writer.closed || elapsed >= MAX_MS) return;
      const fr = img.frames[i];
      const fx = (fr.x || 0) * 2;
      const fy = (fr.y || 0) * 2;
      drawFrame(canvas, W, H, await img.getFrameData(i), fx, fy, fr.width, fr.height, fr.blend !== false);
      const frame = flatten(canvas, pixels);
      const reps = Math.max(1, Math.round(frameDelay(fr.delay) / step));
      for (let r = 0; r < reps && !writer.closed; r++) await writer.write(frame);
      elapsed += reps * step;
      if (fr.dispose) clearRect(canvas, W, H, fx, fy, fr.width, fr.height);
    }
  } while (elapsed < minMs && !writer.closed);
}

function convertToMp4(img, outputPath, audioPath, minMs) {
  const step = frameStep(img);
  const args = [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${img.width}x${img.height}`, '-framerate', `1000/${step}`, '-i', 'pipe:0',
  ];
  if (audioPath) args.push('-i', audioPath);
  args.push('-map', '0:v:0');
  if (audioPath) args.push('-map', '1:a:0', '-c:a', 'aac', '-b:a', '128k', '-shortest');
  args.push(
    '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
    '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart', outputPath,
  );

  return new Promise((resolve, reject) => {
    let feeding = Promise.resolve();
    let feedError = null;
    const onSpawn = (child) => {
      const writer = makeWriter(child.stdin);
      feeding = pipeFrames(img, writer, step, minMs)
        .catch((e) => { feedError = e; child.kill(); })
        .finally(() => writer.end());
    };
    execFfmpeg(ffmpegPath, args, { timeout: 120000, onSpawn }, async (err, _out, stderr) => {
      await feeding;
      if (err instanceof FfmpegBusyError) return reject(err);
      if (feedError) return reject(feedError);
      if (err) return reject(new Error(`${err.message} ${String(stderr || '').trim().split('\n').slice(-3).join(' | ')}`));
      resolve();
    });
  });
}

module.exports = {
  command: '#tomp4',
  aliases: ['#stickertovideo', '#s2mp4'],
  handler: async (message, sock, reply) => {
    const chat = message.key.remoteJid;

    const target = getStickerTarget(message);
    if (!target) return reply('Responde a un sticker animado con *#tomp4*.');

    await sendReaction(sock, message, '⏳');

    const outputPath = filepathTemp('tomp4_out', '.mp4');
    const audioPath  = filepathTemp('tomp4_audio', '.ogg');

    try {
      const buffer = await downloadMediaMessage(target, 'buffer', {});
      if (!isWebp(buffer)) {
        await sendReaction(sock, message, '❌');
        return reply('Ese tipo de sticker no se puede pasar a video.');
      }
      const img = await loadSticker(buffer);

      const audioMsg = stickerAudioMessage(target);
      const audio = audioMsg && await downloadAudio(audioMsg);
      if (audio) fs.writeFileSync(audioPath, audio);
      const minMs = audio ? Math.min(MAX_MS, (audioMsg.seconds || 0) * 1000 || DEFAULT_AUDIO_MS) : 0;

      await convertToMp4(img, outputPath, audio ? audioPath : null, minMs);

      await sock.sendMessage(
        chat,
        audio ? { video: fs.readFileSync(outputPath), mimetype: 'video/mp4' } : { video: fs.readFileSync(outputPath), gifPlayback: true },
        { quoted: message }
      );

      await sendReaction(sock, message, '✅');
    } catch (err) {
      if (err instanceof FfmpegBusyError) return sendReaction(sock, message, '🕐');
      logger.error('Error en #tomp4: ' + err.message);
      await sendReaction(sock, message, '❌');
      reply('No se pudo convertir el sticker. Asegúrate de que sea un sticker animado.');
    } finally {
      for (const p of [outputPath, audioPath]) {
        try { fs.unlinkSync(p); } catch {}
      }
    }
  },
};
