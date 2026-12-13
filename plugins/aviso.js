'use strict';

// #aviso → los dueños mandan un comunicado a uno o varios grupos (desde un grupo o por privado).
//   #aviso 0007 Tiempo restante 0000 Bot      → al grupo con ID 0007
//   #aviso 0007 0012 Mensaje                  → a varios grupos
//   #aviso todos Mensaje                      → a todos los grupos
//   #aviso Mensaje                            → (dentro de un grupo) a ese mismo grupo
//   También puedes responder a un mensaje (o mandar foto/video) con #aviso <ID>.
// Los IDs salen con #listgrupos.

const logger = require('../utils/logger');
const groupIds = require('../utils/groupIds');
const { getAllGroups } = require('../utils/groupList');
const { argsOf, quotedText, findMedia, downloadMedia, sleep } = require('../utils/extra');
const { unwrapMessage } = require('../utils/common');
const { isGroupActive } = require('../config/settings');

const HEADER = '*BOT AVISO PREVIEW*';
const GAP_MS = [2500, 5000];
const rand = ([a, b]) => a + Math.random() * (b - a)

const USAGE = 'Uso:\n*#aviso <ID> <mensaje>*  (el ID sale con #listgrupos)\n*#aviso 0007 0012 <mensaje>*  (varios grupos)\n*#aviso todos <mensaje>*\nDentro de un grupo, *#aviso <mensaje>* lo manda a ese grupo.';

async function buildContent(message, text) {
  const own = unwrapMessage(message.message) || {};
  let found = null;
  if (own.imageMessage || own.videoMessage) {
    found = { kind: own.videoMessage ? 'video' : 'image', target: { key: message.key, message: own } };
  } else {
    found = findMedia(message, ['image', 'video']);
  }
  const caption = `${HEADER}\n\n${text}`.trim();
  if (found) {
    const buffer = await downloadMedia(found.target);
    return found.kind === 'video' ? { video: buffer, caption } : { image: buffer, caption };
  }
  return { text: caption };
}

async function handler(message, sock, reply, isGroup, body) {
  let rest = argsOf(body);
  const chat = message.key.remoteJid;

  let groups;
  try {
    groups = groupIds.assign(await getAllGroups(sock));
  } catch (e) {
    logger.error(`#aviso: no pude leer los grupos: ${e.message}`);
    return reply('No pude leer la lista de grupos. Prueba otra vez.');
  }
  const byId = new Map(groups.map((g) => [g.id, g]));

  let targets = [];
  const all = rest.match(/^(todos|all)\b\s*/i);
  if (all) {
    targets = groups.filter((g) => isGroupActive(g.jid));
    rest = rest.slice(all[0].length);
  } else {
    const unknown = [];
    for (let m = rest.match(/^(\d{4})\b[\s,]*/); m; m = rest.match(/^(\d{4})\b[\s,]*/)) {
      const g = byId.get(m[1]);
      if (g) { if (!targets.includes(g)) targets.push(g); } else unknown.push(m[1]);
      rest = rest.slice(m[0].length);
    }
    if (unknown.length) return reply(`No existe el ID ${unknown.join(', ')}. Mira la lista con #listgrupos.`);
    if (!targets.length) {
      const here = isGroup ? groups.find((g) => g.jid === chat) : null;
      if (!here) return reply(USAGE);
      targets = [here];
    }
  }

  const off = targets.filter((g) => !isGroupActive(g.jid));
  if (off.length) return reply(`Estos grupos tienen la actividad apagada: ${off.map((g) => g.id).join(', ')}.\nEnciéndelos con #actividad-on <ID> para mandarles avisos.`);
  if (!targets.length) return reply('No hay grupos con actividad encendida.');

  const text = rest.trim() || quotedText(message);
  const hasMedia = !!(unwrapMessage(message.message)?.imageMessage || unwrapMessage(message.message)?.videoMessage || findMedia(message, ['image', 'video']));
  if (!text && !hasMedia) return reply(`Falta el mensaje.\n\n${USAGE}`);

  let content;
  try {
    content = await buildContent(message, text);
  } catch (e) {
    logger.error(`#aviso: no pude preparar el mensaje: ${e.message}`);
    return reply('No pude descargar la foto o el video. Prueba otra vez.');
  }

  if (targets.length === 1) {
    const g = targets[0];
    try {
      await sock.sendMessage(g.jid, content);
      return reply(g.jid === chat ? 'Aviso enviado.' : `Aviso enviado a "${g.name}" (ID ${g.id}).`);
    } catch (e) {
      logger.error(`#aviso: falló en "${g.name}": ${e.message}`);
      return reply(`No pude enviar el aviso a "${g.name}". ¿El bot sigue en el grupo?`);
    }
  }

  await reply(`Enviando el aviso a ${targets.length} grupos...`);
  (async () => {
    const failed = [];
    for (const g of targets) {
      try { await sock.sendMessage(g.jid, content); } catch (e) { failed.push(g.id); logger.warn(`#aviso: falló en "${g.name}": ${e.message}`); }
      await sleep(rand(GAP_MS));
    }
    await reply(`Aviso enviado a ${targets.length - failed.length} de ${targets.length} grupos.${failed.length ? `\nFallaron: ${failed.join(', ')}` : ''}`);
  })().catch((e) => logger.error(`#aviso: ${e?.stack || e}`));
}

module.exports = { command: '#aviso', aliases: ['#comunicado'], ownerOnly: true, handler };
