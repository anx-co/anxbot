'use strict';

// #recordar <tiempo> <texto>   ej: #recordar 30m sacar la pizza  ·  #recordar 1h30m reunión  ·  #recordar 2d pagar
// #recordatorios               lista los tuyos       #recordar borrar <n>   quita uno
// Se guardan en config/reminders.json: sobreviven a reinicios del bot. Tiempo: s, m, h, d (máximo 30 días).

const fs = require('fs');
const path = require('path');
const logger = require('../utils/logger');
const { argsOf, commandOf, digits } = require('../utils/extra');
const { clock, TZ } = require('../utils/timefmt');

const FILE = path.join(__dirname, '..', 'config', 'reminders.json');
const MIN_SECONDS = Number(process.env.REMINDER_MIN_SECONDS) || 10;
const MAX_DAYS = 30;
const MAX_PER_USER = 10;
const UNIT = { s: 1, m: 60, h: 3600, d: 86400 };

let list = [];
try { list = JSON.parse(fs.readFileSync(FILE, 'utf8')); if (!Array.isArray(list)) list = []; } catch { list = []; }

function save() {
  try {
    fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(list));
    fs.renameSync(`${FILE}.tmp`, FILE);
  } catch (e) { logger.warn(`recordatorios: no pude guardar: ${e.message}`); }
}

function parseDelay(text) {
  const m = text.match(/^((?:\d+\s*[smhd])+)\s+([\s\S]+)$/i);
  if (!m) return null;
  let seconds = 0;
  for (const [, n, u] of m[1].matchAll(/(\d+)\s*([smhd])/gi)) seconds += Number(n) * UNIT[u.toLowerCase()];
  return { seconds, text: m[2].trim() };
}

const fmtLeft = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  const d = Math.floor(s / 86400); const h = Math.floor((s % 86400) / 3600); const m = Math.floor((s % 3600) / 60);
  return [d && `${d}d`, h && `${h}h`, m && `${m}m`, !d && !h && `${s % 60}s`].filter(Boolean).join(' ') || '0s';
};

async function tick() {
  const now = Date.now();
  const due = list.filter((r) => r.at <= now);
  if (!due.length) return;
  const bot = global.__bot;
  for (const r of due) {
    const sock = bot?.getSock?.(r.sid);
    if (!sock) { if (now - r.at > 24 * 3600 * 1000) list = list.filter((x) => x !== r); continue; } // bot sin conexión: se reintenta
    try {
      await sock.sendMessage(r.chat, { text: `⏰ @${digits(r.who)} *Recordatorio:* ${r.text}`, mentions: [r.who] });
      list = list.filter((x) => x !== r);
    } catch (e) {
      r.fails = (r.fails || 0) + 1;
      logger.warn(`recordatorio: no pude avisar (${r.fails}/3): ${e.message}`);
      if (r.fails >= 3) list = list.filter((x) => x !== r);
    }
  }
  save();
}

// Un solo temporizador, aunque el plugin se recargue con #actualizar
clearInterval(global.__reminderTimer);
global.__reminderTimer = setInterval(() => tick().catch((e) => logger.warn(`recordatorios: ${e.message}`)), 10 * 1000);
global.__reminderTimer.unref?.();

async function handler(message, sock, reply, isGroup, body) {
  const cmd = commandOf(body);
  const arg = argsOf(body);
  const who = message.key.participant || message.key.remoteJid;
  const mine = () => list.filter((r) => digits(r.who) === digits(who) && r.chat === message.key.remoteJid).sort((a, b) => a.at - b.at);

  if (cmd === '#recordatorios' || /^(lista|ver)$/i.test(arg)) {
    const rows = mine().map((r, i) => `${i + 1}. en ${fmtLeft(r.at - Date.now())} (${clock(new Date(r.at), true)}) — ${r.text.slice(0, 60)}`);
    return reply(rows.length ? `*Tus recordatorios*\n${rows.join('\n')}\n\nQuitar uno: #recordar borrar <n>` : 'No tienes recordatorios en este chat.');
  }

  const del = arg.match(/^(borrar|quitar|eliminar)\s+(\d+)$/i);
  if (del) {
    const target = mine()[Number(del[2]) - 1];
    if (!target) return reply('Ese recordatorio no existe. Mira la lista con #recordatorios.');
    list = list.filter((r) => r !== target);
    save();
    return reply('Recordatorio borrado.');
  }

  const p = parseDelay(arg);
  if (!p) return reply(`Uso: *#recordar 30m sacar la pizza*\nTiempo con s, m, h o d (ej. 90m, 1h30m, 2d). Zona horaria: ${TZ}.\nTambién: #recordatorios`);
  if (p.seconds < MIN_SECONDS) return reply(`El mínimo es ${MIN_SECONDS} segundos.`);
  if (p.seconds > MAX_DAYS * 86400) return reply(`El máximo es ${MAX_DAYS} días.`);
  if (mine().length >= MAX_PER_USER) return reply(`Ya tienes ${MAX_PER_USER} recordatorios. Borra alguno con #recordar borrar <n>.`);

  const at = Date.now() + p.seconds * 1000;
  list.push({ sid: global.__bot?.sidOf?.(sock) || 'main', chat: message.key.remoteJid, who, text: p.text.slice(0, 300), at });
  save();
  return reply(`⏰ Listo, te aviso en ${fmtLeft(p.seconds * 1000)} (${clock(new Date(at), p.seconds > 43200)}).`);
}

module.exports = { command: '#recordar', aliases: ['#recordatorio', '#recordatorios'], handler, parseDelay };
