'use strict';

// Audios:
//   #tts <texto>        → convierte texto en nota de voz (#voz). Otro idioma: #tts -en hello world
//   #tomp3              → responde a un video o audio y lo pasa a mp3
//   #toptt              → responde a un audio/video y lo manda como nota de voz (#tovoz)

const fs = require('fs');
const logger = require('../utils/logger');
const { sendReaction, filepathTemp } = require('../utils/common');
const { execFfmpeg, FfmpegBusyError } = require('../utils/ffmpegQueue');
const ffmpegPath = require('../utils/ffmpegBin').resolveFfmpegPath();
const { argsOf, commandOf, quotedText, findMedia, downloadMedia } = require('../utils/extra');

const TTS = new Set(['#tts', '#voz']);
const TO_MP3 = new Set(['#tomp3']);
const MAX_TTS_CHARS = 600;
const CHUNK = 180;
const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';

function ffmpeg(args) {
  return new Promise((resolve, reject) => {
    execFfmpeg(ffmpegPath, args, { timeout: 120000 }, (err, _o, stderr) => {
      if (err) {
        if (err instanceof FfmpegBusyError) return reject(err);
        return reject(new Error(`${err.message} ${String(stderr || '').trim().split('\n').slice(-2).join(' | ')}`));
      }
      resolve();
    });
  });
}

function splitText(text) {
  const words = text.split(/\s+/);
  const chunks = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > CHUNK) {
      if (cur) chunks.push(cur);
      cur = w.slice(0, CHUNK);
    } else cur = (cur + ' ' + w).trim();
  }
  if (cur) chunks.push(cur);
  return chunks;
}

async function textToMp3(text, lang) {
  const parts = [];
  for (const chunk of splitText(text)) {
    const url = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(lang)}&q=${encodeURIComponent(chunk)}`;
    const res = await fetch(url, { headers: { 'User-Agent': UA, Referer: 'https://translate.google.com/' }, signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`TTS HTTP ${res.status}`);
    parts.push(Buffer.from(await res.arrayBuffer()));
  }
  return Buffer.concat(parts);
}

/** Convierte un buffer de audio/video con ffmpeg y devuelve el resultado. */
async function convert(buffer, outExt, outArgs) {
  const inp = filepathTemp('aud_in');
  const out = filepathTemp('aud_out', outExt);
  try {
    fs.writeFileSync(inp, buffer);
    await ffmpeg(['-hide_banner', '-loglevel', 'error', '-y', '-i', inp, '-vn', ...outArgs, out]);
    return fs.readFileSync(out);
  } finally {
    for (const p of [inp, out]) { try { fs.unlinkSync(p); } catch {} }
  }
}

const OPUS = ['-c:a', 'libopus', '-b:a', '48k', '-ac', '1', '-ar', '48000', '-f', 'ogg'];

async function handler(message, sock, reply, isGroup, body) {
  const cmd = commandOf(body);
  const chat = message.key.remoteJid;

  if (TTS.has(cmd)) {
    let text = argsOf(body) || quotedText(message);
    let lang = 'es';
    const l = text.match(/^-([a-z]{2}(?:-[A-Za-z]{2})?)\s+/);
    if (l) { lang = l[1]; text = text.slice(l[0].length); }
    if (!text) return reply('Escribe el texto.\nEjemplo: *#tts hola, ¿cómo estás?*\nOtro idioma: *#tts -en hello everyone*');
    if (text.length > MAX_TTS_CHARS) return reply(`El texto puede tener hasta ${MAX_TTS_CHARS} letras.`);
    await sendReaction(sock, message, '🎙️');
    try {
      const mp3 = await textToMp3(text, lang);
      const audio = await convert(mp3, '.ogg', OPUS);
      await sock.sendMessage(chat, { audio, mimetype: 'audio/ogg; codecs=opus', ptt: true }, { quoted: message });
      return sendReaction(sock, message, '✅');
    } catch (e) {
      if (e instanceof FfmpegBusyError) return sendReaction(sock, message, '🕐');
      logger.error(`Error en #tts: ${e.message}`);
      await sendReaction(sock, message, '❌');
      return reply('No pude crear el audio. Revisa el idioma o prueba otra vez.');
    }
  }

  const found = findMedia(message, ['audio', 'video']);
  if (!found) return reply(`Responde a un audio o video con *${cmd}*.`);
  await sendReaction(sock, message, '⏳');
  try {
    const buffer = await downloadMedia(found.target);
    if (TO_MP3.has(cmd)) {
      const audio = await convert(buffer, '.mp3', ['-c:a', 'libmp3lame', '-b:a', '128k']);
      await sock.sendMessage(chat, { audio, mimetype: 'audio/mpeg', fileName: 'audio.mp3' }, { quoted: message });
    } else {
      const audio = await convert(buffer, '.ogg', OPUS);
      await sock.sendMessage(chat, { audio, mimetype: 'audio/ogg; codecs=opus', ptt: true }, { quoted: message });
    }
    return sendReaction(sock, message, '✅');
  } catch (e) {
    if (e instanceof FfmpegBusyError) return sendReaction(sock, message, '🕐');
    logger.error(`Error en ${cmd}: ${e.message}`);
    await sendReaction(sock, message, '❌');
    return reply('No pude convertir el audio.');
  }
}

module.exports = {
  command: '#tts',
  aliases: ['#voz', '#tomp3', '#toptt', '#tovoz'],
  handler,
};
