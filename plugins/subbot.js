'use strict';

// #subbot <número>   → te doy un código para vincular TU WhatsApp como bot
// #subbot qr         → te mando un QR para escanear
// #subbot salir      → quita tu subbot
// #subbots           → (dueño) lista de subbots
// #delsubbot <núm>   → (dueño) elimina uno
// Solo por chat privado, para que nadie más vea el código.

const logger = require('../utils/logger');
const { argsOf, commandOf, digits } = require('../utils/extra');
const { clock, duration } = require('../utils/timefmt');

const HELP = `*Subbot*: convierte tu WhatsApp en un bot con los mismos comandos.
• *#subbot 573001234567* — vincular con código (pon TU número con código de país)
• *#subbot qr* — vincular escaneando un QR
• *#subbot salir* — quitar tu subbot
Dura mientras el bot principal esté encendido. Se vincula desde WhatsApp > Dispositivos vinculados.`;

function requesterKey(key) {
  const phone = [key.remoteJidAlt, key.participantAlt, key.senderPn, key.remoteJid]
    .find((j) => typeof j === 'string' && j.endsWith('@s.whatsapp.net'));
  return digits(phone || key.remoteJid);
}

async function handler(message, sock, reply, isGroup, body, owner) {
  const subs = global.__bot?.subbots;
  if (!subs) return reply('Los subbots no están disponibles.');
  const cmd = commandOf(body);
  const arg = argsOf(body).trim();

  if (cmd === '#subbots' || cmd === '#delsubbot') {
    if (!owner) return;
    if (cmd === '#subbots') {
      const all = subs.list();
      if (!all.length) return reply(`No hay subbots. Máximo permitido: ${subs.maxSubs()}.`);
      const rows = all.map((s, i) => `${i + 1}. ${s.number ? `+${s.number}` : s.key} — ${s.status === 'online' ? `🟢 ${duration(Date.now() - s.since)} en línea` : s.linked ? '🔴 reconectando' : '⏳ vinculando'}`);
      return reply(`*Subbots (${all.length}/${subs.maxSubs()})*\n${rows.join('\n')}`);
    }
    const target = subs.find(arg);
    if (!target) return reply('No encontré ese subbot. Usa #subbots y escribe su número: #delsubbot 573001234567');
    await subs.destroy(target.key, { logout: true });
    return reply(`Subbot ${target.number ? `+${target.number}` : target.key} eliminado.`);
  }

  if (isGroup) return reply('Por seguridad pide tu subbot en un chat *privado* conmigo: escríbeme #subbot por privado.');

  const key = requesterKey(message.key);
  if (!key) return reply('No pude identificarte. Prueba otra vez.');
  const chat = message.key.remoteJid;
  const lower = arg.toLowerCase();
  const existing = subs.get(key);

  if (/^(salir|eliminar|borrar|quitar|cancelar|stop)$/.test(lower)) {
    if (!existing) return reply('No tienes ningún subbot.');
    await subs.destroy(key, { logout: true });
    return reply('Listo, quité tu subbot y cerré su sesión.');
  }

  if (existing) {
    return reply(existing.linked
      ? `Ya tienes un subbot${existing.number ? ` (+${existing.number})` : ''}: ${existing.status === 'online' ? 'en línea 🟢' : 'reconectando 🔴'}. Para quitarlo: *#subbot salir*`
      : 'Ya tienes una vinculación en curso. Termínala o cancélala con *#subbot cancelar*.');
  }

  const number = lower.replace(/\D/g, '');
  let mode;
  if (lower === 'qr') mode = 'qr';
  else if (number.length >= 8 && number.length <= 15 && /^[+\d\s()-]+$/.test(arg)) mode = 'code';
  else return reply(HELP);

  if (mode === 'code') {
    const mine = digits(sock.user?.id);
    if (number === mine) return reply('Ese es el número del bot principal. Pon el número que quieres vincular como subbot.');
    if (subs.list().some((s) => s.number === number)) return reply('Ese número ya es un subbot.');
  }

  const hooks = {
    onCode: (code) => reply(`Tu código de vinculación: *${code}*\n\nEn tu WhatsApp: Ajustes > Dispositivos vinculados > Vincular un dispositivo > *Vincular con el número de teléfono* y escribe el código.\nTienes 3 minutos.`),
    onQr: async (qr, n) => {
      try {
        const QRCode = require('qrcode');
        const image = await QRCode.toBuffer(qr, { width: 480, margin: 2 });
        await sock.sendMessage(chat, { image, caption: `Escanéalo desde WhatsApp > Dispositivos vinculados > Vincular un dispositivo (${n}/5). Se renueva solo si no alcanzas.` });
      } catch (e) {
        logger.error(`subbot: no pude crear el QR: ${e.message}`);
        subs.destroy(key);
        reply('No pude crear el QR. Prueba con código: *#subbot 573001234567*');
      }
    },
    onLinked: (s) => reply(`✅ Listo: ${s.number ? `+${s.number}` : 'tu número'} ya es un subbot. Desde ese WhatsApp ya responde a los comandos (#menu). Para quitarlo: *#subbot salir*`),
    onTimeout: () => reply('⌛ Se acabó el tiempo y no se vinculó. Vuelve a pedirlo con *#subbot*.'),
    onError: (msg) => reply(msg),
    onLoggedOut: () => reply('Tu subbot cerró sesión desde el celular y fue eliminado. Puedes crear otro con *#subbot*.'),
  };

  try {
    subs.start({ key, mode, number: mode === 'code' ? number : '', hooks });
  } catch (e) {
    if (e.code === 'full') return reply(`Ya hay ${subs.maxSubs()} subbots (el máximo). Intenta más tarde.`);
    logger.error(`subbot: ${e.message}`);
    return reply('No pude iniciar el subbot. Prueba otra vez.');
  }
  return reply(mode === 'code' ? 'Generando tu código de vinculación... un momento.' : 'Generando tu QR... un momento.');
}

module.exports = { command: '#subbot', aliases: ['#serbot', '#subbots', '#delsubbot'], handler };
