'use strict';

// #bienvenida on|off          (admins del grupo) saluda a quien entra y se despide de quien sale
// #bienvenida texto <mensaje> cambia el saludo. Se puede usar @user y {grupo}.   Ej: #bienvenida texto Hola @user, bienvenido a {grupo} 🎉
// #bienvenida                 muestra el estado

const fs = require('fs');
const path = require('path');
const logger = require('../utils/logger');
const { isGroupActive } = require('../config/settings');
const { argsOf } = require('../utils/extra');
const { digits, isAdminP, senderParticipant, botParticipant } = require('../utils/groups');

const FILE = path.join(__dirname, '..', 'config', 'welcome.json');
const DEFAULT_WELCOME = '👋 Bienvenido @user a *{grupo}*';
const DEFAULT_BYE = '👋 @user salió del grupo';

let data = { groups: {} };
try { data = { groups: JSON.parse(fs.readFileSync(FILE, 'utf8')).groups || {} }; } catch {}

function save() {
  try {
    fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(data));
    fs.renameSync(`${FILE}.tmp`, FILE);
  } catch (e) { logger.warn(`bienvenida: no pude guardar: ${e.message}`); }
}

const render = (tpl, jid, group) => tpl.replace(/@user/gi, `@${digits(jid)}`).replace(/\{grupo\}/gi, group);

/** Llamado por utils/groupEvents.js cuando alguien entra o sale de un grupo. */
async function onParticipants(sock, update) {
  const cfg = data.groups[update.id];
  if (!cfg?.on || !isGroupActive(update.id)) return;
  if (update.action !== 'add' && update.action !== 'remove') return;
  const meta = await sock.groupMetadata(update.id).catch(() => null);
  const group = meta?.subject || 'el grupo';
  const botNum = digits(sock.user?.id);
  const botLid = digits(sock.user?.lid);
  for (const p of update.participants || []) {
    const jid = typeof p === 'string' ? p : p.id || p.phoneNumber;
    if (!jid || [botNum, botLid].includes(digits(jid))) continue;
    const text = update.action === 'add' ? render(cfg.text || DEFAULT_WELCOME, jid, group) : render(cfg.bye || DEFAULT_BYE, jid, group);
    try { await sock.sendMessage(update.id, { text, mentions: [jid] }); } catch (e) { logger.warn(`bienvenida: ${e.message}`); }
  }
}

async function handler(message, sock, reply, isGroup, body, owner) {
  if (!isGroup) return reply('La bienvenida solo funciona en grupos.');
  const chat = message.key.remoteJid;
  const meta = await sock.groupMetadata(chat);
  if (!owner && !isAdminP(senderParticipant(meta, message.key))) return reply('Solo los admins del grupo pueden usar este comando.');

  const arg = argsOf(body);
  const cfg = data.groups[chat] || (data.groups[chat] = { on: false });
  if (/^on$/i.test(arg)) {
    cfg.on = true;
    save();
    return reply(`Bienvenida *activada*.${isAdminP(botParticipant(meta, sock)) ? '' : '\nAviso: con el bot sin ser admin igual saluda, pero no siempre ve quién entra.'}\nMensaje: ${cfg.text || DEFAULT_WELCOME}`);
  }
  if (/^off$/i.test(arg)) { cfg.on = false; save(); return reply('Bienvenida *desactivada*.'); }
  const t = arg.match(/^texto\s+([\s\S]+)$/i);
  if (t) { cfg.text = t[1].trim().slice(0, 400); save(); return reply(`Mensaje de bienvenida cambiado:\n${cfg.text}`); }
  return reply(`Bienvenida: *${cfg.on ? 'activada' : 'desactivada'}*\nMensaje: ${cfg.text || DEFAULT_WELCOME}\nUsa: #bienvenida on · #bienvenida off · #bienvenida texto <mensaje>`);
}

module.exports = { command: '#bienvenida', aliases: [], handler, onParticipants };
