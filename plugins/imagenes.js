'use strict';

// Imágenes:
//   #imagen <descripción>   → crea una imagen con IA a partir de texto (#crearimagen, #texto2img)
//                             opcional: "vertical" u "horizontal" al inicio. Ej: #imagen vertical un gato astronauta
//   #img <búsqueda>         → busca y manda imágenes de internet (#imagenes). Ej: #img 3 paisajes de montaña

const logger = require('../utils/logger');
const { sendReaction } = require('../utils/common');
const { argsOf, commandOf, createLimiter, sleep } = require('../utils/extra');

const GEN = new Set(['#imagen', '#crearimagen', '#texto2img']);
const MAX_IMAGES = 5;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';
// Pollinations anónimo permite ~1 imagen cada 15 s: se hace una a la vez con pausa.
const GEN_GAP_MS = 16 * 1000;
const genQueue = createLimiter(1);
let lastGen = 0;

async function generate(prompt, size) {
  const wait = lastGen + GEN_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  const seed = Math.floor(Math.random() * 1e9);
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=${size.w}&height=${size.h}&model=flux&nologo=true&seed=${seed}`;
  const headers = { 'User-Agent': UA };
  if (process.env.POLLINATIONS_KEY) headers.Authorization = `Bearer ${process.env.POLLINATIONS_KEY}`;
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(120 * 1000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (!String(res.headers.get('content-type') || '').startsWith('image/')) throw new Error('la respuesta no es una imagen');
    return Buffer.from(await res.arrayBuffer());
  } finally {
    lastGen = Date.now();
  }
}

async function searchImages(query) {
  const url = `https://www.bing.com/images/search?q=${encodeURIComponent(query)}&form=HDRSC2&first=1&adlt=strict&setlang=es`;
  const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'es-ES,es;q=0.9' }, signal: AbortSignal.timeout(20 * 1000) });
  if (!res.ok) throw new Error(`Bing HTTP ${res.status}`);
  const html = await res.text();
  const urls = [];
  for (const m of html.matchAll(/murl&quot;:&quot;(.*?)&quot;/g)) {
    const u = m[1].replace(/&amp;/g, '&');
    if (/^https?:\/\//i.test(u) && !urls.includes(u)) urls.push(u);
    if (urls.length >= 25) break;
  }
  return urls;
}

async function downloadImage(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15 * 1000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const type = String(res.headers.get('content-type') || '');
  if (!/^image\/(jpeg|png|webp)/i.test(type)) throw new Error('no es jpg/png/webp');
  if (Number(res.headers.get('content-length')) > MAX_IMAGE_BYTES) throw new Error('muy grande');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_IMAGE_BYTES || buf.length < 2000) throw new Error('tamaño no válido');
  return buf;
}

async function handler(message, sock, reply, isGroup, body) {
  const cmd = commandOf(body);
  const chat = message.key.remoteJid;
  let arg = argsOf(body);

  if (GEN.has(cmd)) {
    let size = { w: 1024, h: 1024 };
    const m = arg.match(/^(vertical|horizontal)\s+/i);
    if (m) {
      size = m[1].toLowerCase() === 'vertical' ? { w: 768, h: 1344 } : { w: 1344, h: 768 };
      arg = arg.slice(m[0].length);
    }
    if (!arg) return reply('Describe la imagen.\nEjemplo: *#imagen un gato astronauta en la luna, estilo realista*');
    if (arg.length > 500) return reply('La descripción puede tener hasta 500 letras.');
    await sendReaction(sock, message, '🎨');
    try {
      const image = await genQueue(() => generate(arg, size));
      await sock.sendMessage(chat, { image, caption: arg.slice(0, 200) }, { quoted: message });
      return sendReaction(sock, message, '✅');
    } catch (e) {
      logger.error(`Error en #imagen: ${e.message}`);
      await sendReaction(sock, message, '❌');
      return reply('No pude crear la imagen ahora (el servicio puede estar ocupado). Prueba otra vez en un momento.');
    }
  }

  // #img <búsqueda>
  let count = 1;
  const n = arg.match(/^(\d)\s+/);
  if (n) { count = Math.min(Math.max(Number(n[1]), 1), MAX_IMAGES); arg = arg.slice(n[0].length); }
  if (!arg) return reply('Escribe qué imagen buscar.\nEjemplo: *#img paisajes de montaña*  o  *#img 3 gatos*');
  await sendReaction(sock, message, '🔎');
  try {
    const urls = await searchImages(arg);
    if (!urls.length) {
      await sendReaction(sock, message, '❌');
      return reply('No encontré imágenes para eso.');
    }
    let sent = 0;
    for (const u of urls) {
      if (sent >= count) break;
      try {
        const image = await downloadImage(u);
        await sock.sendMessage(chat, { image, caption: sent === 0 ? arg : undefined }, { quoted: message });
        sent++;
      } catch { /* siguiente resultado */ }
    }
    if (!sent) {
      await sendReaction(sock, message, '❌');
      return reply('Encontré resultados pero no pude bajar ninguno. Prueba con otra búsqueda.');
    }
    return sendReaction(sock, message, '✅');
  } catch (e) {
    logger.error(`Error en #img: ${e.message}`);
    await sendReaction(sock, message, '❌');
    return reply('No pude buscar imágenes ahora. Prueba otra vez en un momento.');
  }
}

module.exports = {
  command: '#imagen',
  aliases: ['#crearimagen', '#texto2img', '#img', '#imagenes'],
  handler,
};
