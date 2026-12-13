const fs = require('fs');
const webpmux = require('node-webpmux');
const { downloadMediaMessage } = require('../utils/baileys');
const { sendReaction, filepathTemp, unwrapMessage } = require('../utils/common');
const { execFfmpeg, FfmpegBusyError } = require('../utils/ffmpegQueue');
const ffmpegPath = require('../utils/ffmpegBin').resolveFfmpegPath();
const logger = require('../utils/logger');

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

let libReady;

async function firstFrame(buffer) {
  libReady ||= webpmux.Image.initLib();
  await libReady;
  const img = new webpmux.Image();
  await img.load(buffer);
  if (!img.hasAnim) {
    return { rgba: await img.getImageData(), width: img.width, height: img.height, x: 0, y: 0, canvasW: img.width, canvasH: img.height };
  }
  const fr = img.frames[0];
  return {
    rgba: await img.getFrameData(0),
    width: fr.width,
    height: fr.height,
    x: (fr.x || 0) * 2,
    y: (fr.y || 0) * 2,
    canvasW: img.width,
    canvasH: img.height,
  };
}

function ffmpegRun(args) {
  return new Promise((resolve, reject) => {
    execFfmpeg(ffmpegPath, args, { timeout: 60000 }, (err, _out, stderr) => {
      if (err) {
        if (err instanceof FfmpegBusyError) return reject(err);
        return reject(new Error(`${err.message} ${String(stderr || '').trim().split('\n').slice(-2).join(' | ')}`));
      }
      resolve();
    });
  });
}

async function toJpeg(buffer) {
  const f = await firstFrame(buffer);
  const raw = filepathTemp('toimg_in', '.rgba');
  const out = filepathTemp('toimg_out', '.jpg');
  const thumb = filepathTemp('toimg_thumb', '.jpg');
  try {
    fs.writeFileSync(raw, Buffer.from(f.rgba));
    await ffmpegRun([
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${f.width}x${f.height}`, '-i', raw,
      '-f', 'lavfi', '-i', `color=black:s=${f.canvasW}x${f.canvasH}`,
      '-filter_complex',
      `[1:v][0:v]overlay=${f.x}:${f.y}:format=auto,format=yuvj420p,split[a][b];[b]scale=72:-2[t]`,
      '-map', '[a]', '-frames:v', '1', '-q:v', '2', out,
      '-map', '[t]', '-frames:v', '1', '-q:v', '8', thumb,
    ]);
    return { image: fs.readFileSync(out), jpegThumbnail: fs.readFileSync(thumb), width: f.canvasW, height: f.canvasH };
  } finally {
    for (const p of [raw, out, thumb]) {
      try { fs.unlinkSync(p); } catch {}
    }
  }
}

const isWebp = (b) => b?.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP';

module.exports = {
  command: '#toimg',
  aliases: ['#stickertoimg', '#s2img'],
  handler: async (message, sock, reply) => {
    const chat = message.key.remoteJid;

    const target = getStickerTarget(message);
    if (!target) return reply('Responde a un sticker con *#toimg*.');

    await sendReaction(sock, message, '⏳');

    try {
      const buffer = await downloadMediaMessage(target, 'buffer', {});
      if (!isWebp(buffer)) {
        await sendReaction(sock, message, '❌');
        return reply('Ese tipo de sticker no se puede pasar a imagen.');
      }
      const { image, jpegThumbnail, width, height } = await toJpeg(buffer);
      await sock.sendMessage(chat, { image, mimetype: 'image/jpeg', jpegThumbnail, width, height }, { quoted: message });
      await sendReaction(sock, message, '✅');
    } catch (err) {
      if (err instanceof FfmpegBusyError) return sendReaction(sock, message, '🕐');
      logger.error('Error en #toimg: ' + err.message);
      await sendReaction(sock, message, '❌');
      reply('No se pudo convertir el sticker.');
    }
  },
};
