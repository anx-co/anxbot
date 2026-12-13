'use strict';

// .tx → manda un mensaje a TODOS los grupos donde está el bot (solo el dueño).
//   .tx Hola a todos          → envía ese texto
//   (responder a un mensaje) .tx → reenvía ese mensaje (texto, imagen o video)
//   (foto o video con el texto ".tx pie de foto") → lo envía a todos
// Se manda con una pausa entre grupos para cuidar el número.

const logger = require('../utils/logger');
const { argsOf, quotedOf, findMedia, downloadMedia, sleep } = require('../utils/extra');
const { unwrapMessage } = require('../utils/common');
const { isGroupActive } = require('../config/settings');
const { getAllGroups } = require('../utils/groupList');

const GAP_MS = [3000, 6000];
let running = false;

const rand = ([a, b]) => a + Math.random() * (b - a);

async function buildContent(message, body) {
  const text = argsOf(body);
  const own = unwrapMessage(message.message) || {};

  // Foto o video enviado junto con el comando (el texto va en el pie)
  if (own.imageMessage || own.videoMessage) {
    return mediaContent({ kind: own.videoMessage ? 'video' : 'image', target: { key: message.key, message: own } }, text);
  }

  // Respondiendo a otro mensaje
  const q = quotedOf(message);
  if (q) {
    if (q.message.imageMessage || q.message.videoMessage) {
      const caption = text || q.message.imageMessage?.caption || q.message.videoMessage?.caption || '';
      return mediaContent(findMedia(message, ['image', 'video']), caption);
    }
    const quoted = q.message.conversation || q.message.extendedTextMessage?.text || '';
    if (text || quoted) return { text: text || quoted };
  }
  return text ? { text } : null;
}

async function mediaContent(found, caption) {
  const buffer = await downloadMedia(found.target);
  return found.kind === 'video' ? { video: buffer, caption } : { image: buffer, caption };
}

async function handler(message, sock, reply, isGroup, body) {
  if (running) return reply('Ya estoy enviando una difusión. Espera a que termine.');
    let content;
  try {
    content = await buildContent(message, body);
  } catch (e) {
    logger.error(`.tx: no pude preparar el mensaje: ${e.message}`);
    return reply('No pude descargar la foto o el video. Prueba otra vez.');
  }
  if (!content) return reply('Escribe el mensaje: *.tx tu mensaje*\nO responde a un mensaje (texto, foto o video) con *.tx*.');

  let groups;
  try {
    groups = await getAllGroups(sock);
  } catch (e) {
    logger.error(`.tx: no pude leer los grupos: ${e.message}`);
    return reply('No pude leer la lista de grupos. Prueba otra vez.');
  }
  // Omite grupos donde el bot no puede escribir (solo admins y el bot no es admin)
  const me = [sock.user?.id, sock.user?.lid].map((j) => String(j || '').split('@')[0].split(':')[0]).filter(Boolean);
  const canWrite = (g) => {
    if (!g.announce) return true;
    const p = g.participants?.find((x) => [x.id, x.lid, x.phoneNumber].some((j) => me.includes(String(j || '').split('@')[0].split(':')[0])));
    return p ? !!p.admin : true; // si no se puede saber, se intenta igual
  };
  const targets = groups.filter((g) => isGroupActive(g.id) && canWrite(g));
  if (!targets.length) return reply('No hay grupos a donde pueda enviar (revisa #actividad).');

  running = true;
  const minutes = Math.ceil((targets.length * 4.5) / 60);
  await reply(`Enviando a ${targets.length} grupos. Tardará unos ${minutes} min.`);

  // En segundo plano para no bloquear los demás comandos del bot
  (async () => {
    let ok = 0;
    let fail = 0;
    for (const g of targets) {
      try {
        await sock.sendMessage(g.id, content);
        ok++;
      } catch (e) {
        fail++;
        logger.warn(`.tx: falló en "${g.subject}": ${e.message}`);
      }
      await sleep(rand(GAP_MS));
    }
    logger.info(`.tx terminado: ${ok} enviados, ${fail} fallidos.`);
    await reply(`Difusión terminada: ${ok} enviados${fail ? `, ${fail} fallidos` : ''}.`);
  })().catch((e) => logger.error(`.tx: ${e?.stack || e}`)).finally(() => { running = false; });
}

module.exports = {
  command: '.tx',
  aliases: ['#tx', '.difusion', '#difusion'],
  ownerOnly: true,
  handler,
};
