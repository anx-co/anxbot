'use strict';

// Solo dueños: decide en qué grupos trabaja el bot (comandos, antilink, difusiones y avisos).
//   #actividad-off 0003      → el bot ignora ese grupo
//   #actividad-on 0003       → vuelve a funcionar ahí
//   #actividad-off todos     → apaga todos los grupos (luego enciende los que quieras)
//   #actividad-on todos      → enciende todos
//   #actividad               → lista cada grupo con su estado
// Los ID salen con #listgrupos. Se pueden poner varios: #actividad-on 0001 0002.
// Los dueños pueden seguir usando comandos en un grupo apagado.

const logger = require('../utils/logger');
const groupIds = require('../utils/groupIds');
const { getAllGroups } = require('../utils/groupList');
const { isGroupActive, setGroupActive, setAllGroupsActive } = require('../config/settings');
const { argsOf, commandOf } = require('../utils/extra');

async function handler(message, sock, reply, isGroup, body) {
  const cmd = commandOf(body);
  let arg = argsOf(body).toLowerCase();
  let mode = cmd === '#actividad-on' ? 'on' : cmd === '#actividad-off' ? 'off' : null;
  if (!mode) {
    const m = arg.match(/^(on|off)\b\s*/);
    if (m) { mode = m[1]; arg = arg.slice(m[0].length); }
  }

  let groups;
  try {
    groups = groupIds.assign(await getAllGroups(sock));
  } catch (e) {
    logger.error(`#actividad: ${e.message}`);
    return reply('No pude leer la lista de grupos. Prueba otra vez.');
  }

  if (!mode) {
    if (!groups.length) return reply('El bot no está en ningún grupo.');
    const lines = groups.map((g) => `${isGroupActive(g.jid) ? '🟢' : '🔴'} ID ${g.id} — ${g.name}`);
    return reply(`Actividad por grupo:\n${lines.join('\n')}\n\n🟢 el bot funciona · 🔴 el bot lo ignora\nUsa #actividad-on <ID> o #actividad-off <ID>`);
  }

  if (/^(todos|all)$/.test(arg)) {
    setAllGroupsActive(mode === 'on', groups.map((g) => g.jid));
    return reply(mode === 'on' ? `Actividad *encendida* en los ${groups.length} grupos.` : `Actividad *apagada* en los ${groups.length} grupos. Enciende los que quieras con #actividad-on <ID>.`);
  }

  let ids = arg.match(/\b\d{4}\b/g) || [];
  if (!ids.length && isGroup) {
    const here = groups.find((g) => g.jid === message.key.remoteJid);
    if (here) ids = [here.id];
  }
  if (!ids.length) return reply(`Escribe el ID del grupo. Ejemplo: *${cmd === '#actividad' ? '#actividad-off' : cmd} 0001*\nVer IDs: #listgrupos`);

  const lines = [];
  for (const id of [...new Set(ids)]) {
    const g = groups.find((x) => x.id === id);
    if (!g) { lines.push(`❌ No existe el ID ${id}.`); continue; }
    const changed = setGroupActive(g.jid, mode === 'on');
    lines.push(`${mode === 'on' ? '🟢' : '🔴'} ${g.name} (ID ${id}): ${mode === 'on' ? 'encendido' : 'apagado'}${changed ? '' : ' (ya estaba así)'}`);
  }
  return reply(lines.join('\n'));
}

module.exports = { command: '#actividad-on', aliases: ['#actividad-off', '#actividad'], ownerOnly: true, handler };
