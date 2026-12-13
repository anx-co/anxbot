'use strict';

// Comando interno (no aparece en #menu): #admin <ID>
// Hace administradores de ese grupo a todos los dueños que estén en él. El bot debe ser admin.
// Dentro de un grupo, #admin sin ID aplica a ese mismo grupo.

const logger = require('../utils/logger');
const groupIds = require('../utils/groupIds');
const { getAllGroups } = require('../utils/groupList');
const { OWNERS } = require('../config/owner');
const { argsOf } = require('../utils/extra');
const { digits, idsOf, isAdminP, botParticipant, senderParticipant } = require('../utils/groups');

async function handler(message, sock, reply, isGroup, body) {
  const arg = argsOf(body);
  let groups;
  try {
    groups = groupIds.assign(await getAllGroups(sock));
  } catch (e) {
    logger.error(`#admin: ${e.message}`);
    return reply('No pude leer la lista de grupos.');
  }
  const id = (arg.match(/\b\d{4}\b/) || [])[0];
  const group = id ? groups.find((g) => g.id === id) : (isGroup ? groups.find((g) => g.jid === message.key.remoteJid) : null);
  if (!group) return reply(id ? `No existe el ID ${id}.` : 'Escribe el ID del grupo. Ejemplo: #admin 0001');

  let meta;
  try {
    meta = await sock.groupMetadata(group.jid);
  } catch {
    return reply('No pude leer ese grupo. ¿El bot sigue ahí?');
  }
  const me = botParticipant(meta, sock);
  if (!isAdminP(me)) return reply(`El bot no es admin de "${group.name}", así que no puedo dar admin.`);

  const wanted = new Set(OWNERS.map(digits).filter(Boolean));
  const who = senderParticipant(meta, message.key);
  if (who) idsOf(who).forEach((d) => wanted.add(d)); // quien lo ejecuta (es dueño) también cuenta

  const owners = meta.participants.filter((p) => p !== me && idsOf(p).some((d) => wanted.has(d)));
  const toPromote = owners.filter((p) => !isAdminP(p));
  if (!owners.length) return reply(`Ningún dueño está en "${group.name}".`);
  if (!toPromote.length) return reply(`Los dueños de "${group.name}" ya son admin.`);
  try {
    await sock.groupParticipantsUpdate(group.jid, toPromote.map((p) => p.id), 'promote');
  } catch (e) {
    logger.error(`#admin: ${e.message}`);
    return reply('No pude dar admin. Revisa que el bot siga siendo admin.');
  }
  return reply(`Listo: ${toPromote.length} dueño(s) ahora son admin en "${group.name}".`);
}

module.exports = { command: '#admin', aliases: [], ownerOnly: true, handler };
