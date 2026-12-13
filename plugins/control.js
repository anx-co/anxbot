'use strict';

// Control del bot (solo dueño):
//   #detener     apaga el bot del todo (no se vuelve a abrir solo)
//   #reiniciar   cierra y vuelve a abrir el bot (no hay que vincular otra vez)
//   #actualizar  carga los últimos cambios de los comandos SIN perder la conexión

const fs = require('fs');
const path = require('path');
const { commandOf } = require('../utils/extra');
const { clock, sameDay, duration } = require('../utils/timefmt');

const RESTART_FILE = path.join(__dirname, '..', 'config', 'restart.json');

const STOP = new Set(['#detener', '#apagar', '#stop']);
const RESTART = new Set(['#reiniciar', '#restart']);
const RELOAD = new Set(['#actualizar', '#recargar', '#reload']);

async function handler(message, sock, reply, isGroup, body) {
  const cmd = commandOf(body);
  const bot = global.__bot;
  if (!bot) return reply('El control del bot no está disponible.');

  if (RELOAD.has(cmd)) {
    const res = bot.reload();
    return reply(res.ok
      ? `Listo, cargué los últimos cambios (${res.count} comandos). La conexión sigue igual.\nSi cambiaste index.js o algo de utils/ (límites, conexión), usa #reiniciar.`
      : `No pude cargar los cambios: ${res.error}\nSigue funcionando la versión anterior.`);
  }
  if (RESTART.has(cmd)) {
    // Se anota dónde avisar: cuando el bot vuelva a conectarse manda "reiniciado con éxito".
    try {
      fs.writeFileSync(RESTART_FILE, JSON.stringify({ chat: message.key.remoteJid, ts: Date.now() }));
    } catch {}
    await reply('Reiniciando... te aviso aquí cuando vuelva a estar en línea.');
    return bot.restart();
  }
  if (STOP.has(cmd)) {
    const started = new Date(Date.now() - process.uptime() * 1000);
    const ended = new Date();
    const withDate = !sameDay(started, ended);
    try {
      await sock.sendMessage(message.key.remoteJid, {
        text: `OK *ADMIN* Cerrando conexion ahora. Adios 👋\nInicio: ${clock(started, withDate)} | Fin: ${clock(ended, withDate)} | Tiempo usado: ${duration(ended - started)}`,
      }, { quoted: message });
    } catch {}
    return bot.stop();
  }
}

module.exports = {
  command: '#detener',
  aliases: ['#apagar', '#stop', '#reiniciar', '#restart', '#actualizar', '#recargar', '#reload'],
  ownerOnly: true,
  handler,
};
