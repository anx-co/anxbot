'use strict';

// #antilink on|off   (admins del grupo o dueños)  — #antilink muestra el estado.
// Con el antilink activo, quien mande un enlace (menos admins y dueños) tiene el mensaje borrado:
//   1.ª vez → advertencia 1/2,  2.ª vez → advertencia 2/2,  3.ª vez → expulsado.
// El bot tiene que ser admin del grupo para borrar mensajes y expulsar.

const fs = require('fs');
const path = require('path');
const logger = require('../utils/logger');
const { isGroupActive } = require('../config/settings');
const { commandOf, argsOf } = require('../utils/extra');
const { digits, isAdminP, botParticipant, senderParticipant } = require('../utils/groups');

const FILE = path.join(__dirname, '..', 'config', 'antilink.json');
const MAX_FORGIVEN = 2;
const NOTICE_EVERY_MS = 10 * 60 * 1000;

const LINK = /(?:https?:\/\/|www\.)[^\s]+|(?:chat\.whatsapp\.com|wa\.me|t\.me|discord\.gg|bit\.ly|tinyurl\.com)\/[^\s]*|(?<![@\w.-])[a-z0-9][a-z0-9-]+\.(?:com|net|org|io|gg|tv|xyz|info|site|online|shop|app|link|ly|cc|club|top|vip|store|live)\b(?:\/[^\s]*)?/i;

let data = { groups: {}, warns: {} };
try {
  const d = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  data = { groups: d.groups || {}, warns: d.warns || {} };
} catch {}

function save() {
  try {
    fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(data));
    fs.renameSync(`${FILE}.tmp`, FILE);
  } catch {}
}

const NEEDS_ADMIN = '⚠️ Para que el antilink funcione necesito ser *administrador* del grupo (para borrar mensajes y expulsar). Hazme admin y vuelve a usar *#antilink on*.';
const seen = new Set();
const lastNotice = new Map();

/** Llamado por index.js con cada mensaje de grupo que no es un comando. Devuelve true si lo castigó. */
async function check(message, sock, body, isOwner) {
  const chat = message.key.remoteJid;
  if (!data.groups[chat] || isOwner || !body || !LINK.test(body)) return false;
  if (!isGroupActive(chat)) return false;
  if (seen.has(message.key.id)) return false;
  seen.add(message.key.id);
  if (seen.size > 500) seen.delete(seen.values().next().value);

  const meta = await sock.groupMetadata(chat);
  const sender = senderParticipant(meta, message.key);
  if (!sender || isAdminP(sender)) return false;

  const me = botParticipant(meta, sock);
  if (!isAdminP(me)) {
    if (Date.now() - (lastNotice.get(chat) || 0) > NOTICE_EVERY_MS) {
      lastNotice.set(chat, Date.now());
      await sock.sendMessage(chat, { text: NEEDS_ADMIN });
    }
    return false;
  }

  const who = `@${digits(sender.id)}`;
  const key = `${chat}|${digits(sender.id)}`;
  try { await sock.sendMessage(chat, { delete: message.key }); } catch (e) { logger.warn(`antilink: no pude borrar: ${e.message}`); }

  const count = (data.warns[key] || 0) + 1;
  if (count > MAX_FORGIVEN) {
    delete data.warns[key];
    save();
    try {
      await sock.groupParticipantsUpdate(chat, [sender.id], 'remove');
      await sock.sendMessage(chat, { text: `🚫 ${who} fue expulsado por enviar enlaces después de ${MAX_FORGIVEN} advertencias.`, mentions: [sender.id] });
    } catch (e) {
      logger.error(`antilink: no pude expulsar: ${e.message}`);
    }
    return true;
  }
  data.warns[key] = count;
  save();
  await sock.sendMessage(chat, {
    text: `⚠️ ${who} el *antilink* está activado: no se permiten enlaces.\nAdvertencia ${count}/${MAX_FORGIVEN}. ${count === MAX_FORGIVEN ? 'La próxima vez serás expulsado.' : 'Si sigues, serás expulsado.'}`,
    mentions: [sender.id],
  });
  return true;
}

async function handler(message, sock, reply, isGroup, body, owner) {
  if (!isGroup) return reply('El antilink solo funciona en grupos.');
  const chat = message.key.remoteJid;
  const opt = argsOf(body).toLowerCase();
  const meta = await sock.groupMetadata(chat);
  const senderP = senderParticipant(meta, message.key);
  if (!owner && !isAdminP(senderP)) return reply('Solo los admins del grupo pueden usar este comando.');
  const botIsAdmin = isAdminP(botParticipant(meta, sock));

  if (opt === 'on') {
    if (!botIsAdmin) return reply(NEEDS_ADMIN.replace('⚠️ ', ''));
    data.groups[chat] = true;
    save();
    return reply(`Antilink *activado*. Quien mande enlaces (menos admins) recibe ${MAX_FORGIVEN} advertencias y a la siguiente es expulsado.`);
  }
  if (opt === 'off') {
    delete data.groups[chat];
    save();
    return reply('Antilink *desactivado*.');
  }
  return reply(`Antilink: *${data.groups[chat] ? 'activado' : 'desactivado'}*${botIsAdmin ? '' : '\n' + NEEDS_ADMIN}\nUsa: #antilink on  o  #antilink off`);
}

module.exports = { command: '#antilink', aliases: [], handler, check };
