'use strict';

// #top → quiénes han usado más el bot (lo puede usar cualquiera).
//   #top 20          muestra los primeros 20 (máximo 30)
//   #top comandos    los comandos más usados

const stats = require('../utils/stats');
const { argsOf } = require('../utils/extra');

const MEDALS = ['🥇', '🥈', '🥉'];

async function handler(message, sock, reply, isGroup, body) {
  const arg = argsOf(body).toLowerCase();
  const { people, commands, since } = stats.totals();
  if (!commands) return reply('Todavía no hay datos. El conteo empieza cuando se usan comandos.');
  const date = new Date(since).toLocaleDateString('es');

  if (/^(comandos|cmds|cmd)$/.test(arg)) {
    const rows = stats.topCommands(10).map((r, i) => `${i + 1}. ${r.cmd} — ${r.count}`);
    return reply(`*Comandos más usados*\n${rows.join('\n')}\n\nDesde ${date}.`);
  }

  const n = Math.min(Math.max(parseInt(arg, 10) || 10, 1), 30);
  const rows = stats.topUsers(n).map((r, i) => `${MEDALS[i] || `${i + 1}.`} ${r.label} — ${r.count}`);
  return reply(`*Top usuarios del bot*\n${rows.join('\n')}\n\n${commands} comandos de ${people} personas, desde ${date}.`);
}

module.exports = { command: '#top', aliases: ['#ranking', '#topusuarios'], handler };
