const logger = require('../utils/logger');
const {
  getSetting, setSetting, allowGroup, removeGroup, STICKER_SECONDS, stickerSeconds,
} = require('../config/settings');

const OPTIONS = {
  '#grupos': {
    key: 'groups',
    on: 'Listo, el bot ya funciona en grupos.',
    off: 'Listo, el bot ya no funciona en grupos. Tú lo puedes seguir usando.',
    status: (on) => `El bot ${on ? 'funciona' : 'no funciona'} en grupos.`,
    already: { on: 'El bot ya funcionaba en grupos.', off: 'El bot ya estaba apagado en grupos.' },
  },
  '#privado': {
    key: 'private',
    on: 'Listo, el bot ya funciona en chats privados.',
    off: 'Listo, el bot ya no funciona en chats privados. Tú lo puedes seguir usando.',
    status: (on) => `El bot ${on ? 'funciona' : 'no funciona'} en chats privados.`,
    already: { on: 'El bot ya funcionaba en chats privados.', off: 'El bot ya estaba apagado en chats privados.' },
  },
  '#limite': {
    key: 'rateLimit',
    on: 'Listo, el límite de comandos está activado.',
    off: 'Listo, quité el límite de comandos. Solo queda el de 10 comandos cada 10 s por persona, que protege el número. Actívalo otra vez con "#limite on".',
    status: (on) => `El límite de comandos está ${on ? 'activado' : 'desactivado'}.`,
    already: { on: 'El límite de comandos ya estaba activado.', off: 'El límite de comandos ya estaba quitado. Actívalo con "#limite on".' },
  },
};

const groupIds = require('../utils/groupIds');
const { getAllGroups } = require('../utils/groupList');
const { isGroupActive } = require('../config/settings');

async function fetchGroups(sock) {
  const all = await getAllGroups(sock, { force: true });
  return groupIds.assign(all).map((g) => ({ id: g.jid, name: g.name, gid: g.id, size: g.size }));
}

async function listGroups(sock, reply) {
  const groups = await fetchGroups(sock);
  if (!groups.length) return reply('El bot no está en ningún grupo.');
  const lines = groups.map((g) => `${isGroupActive(g.id) ? '🟢' : '🔴'} ID ${g.gid} — ${g.name} (${g.size} miembros)`);
  const footer = getSetting('groups') === false
    ? 'Ahora el bot no funciona en ningún grupo. Usa "#grupos on" para encenderlo.'
    : '🟢 el bot funciona · 🔴 lo ignora\nEncender/apagar: #actividad-on <ID> / #actividad-off <ID>\nComunicado: #aviso <ID> <mensaje>';
  return reply(`Grupos donde está el bot (${groups.length}):\n${lines.join('\n')}\n\n${footer}`);
}

async function pickGroup(sock, reply, message, isGroup, arg, cmd) {
  if (!arg) {
    if (!isGroup) {
      await reply(`Escribe el ID del grupo, por ejemplo "${cmd} 0001". Usa "#listgrupos" para ver la lista.`);
      return null;
    }
    const id = message.key.remoteJid;
    const found = (await fetchGroups(sock)).find((g) => g.id === id);
    return found || { id, name: 'este grupo' };
  }
  const groups = await fetchGroups(sock);
  if (/^\d{4}$/.test(arg)) {
    const byId = groups.find((g) => g.gid === arg);
    if (byId) return byId;
  }
  const n = Number(arg);
  if (!Number.isInteger(n) || n < 1 || n > groups.length || /^\d{4}$/.test(arg)) {
    await reply('No hay un grupo con ese ID. Usa "#listgrupos" para ver la lista.');
    return null;
  }
  return groups[n - 1];
}

async function permit(sock, reply, message, isGroup, arg) {
  const group = await pickGroup(sock, reply, message, isGroup, arg, '#permitir');
  if (!group) return;
  const first = !getSetting('allowedGroups').length;
  if (!allowGroup(group.id)) return reply(`"${group.name}" ya estaba permitido.`);
  return reply(first
    ? `Listo, ahora el bot solo funciona en "${group.name}". En los otros grupos ya no va a funcionar.`
    : `Listo, el bot también funciona en "${group.name}".`);
}

async function remove(sock, reply, message, isGroup, arg) {
  const group = await pickGroup(sock, reply, message, isGroup, arg, '#quitar');
  if (!group) return;
  if (!removeGroup(group.id)) return reply(`"${group.name}" no estaba en los grupos permitidos.`);
  return reply(getSetting('allowedGroups').length
    ? `Listo, el bot ya no funciona en "${group.name}".`
    : `Listo, quité "${group.name}". Ya no hay grupos elegidos, así que el bot funciona en todos los grupos.`);
}

const MAX_PACK_TEXT = 60;

const PACK_USAGE = 'Uso: #paquete "nombre" "autor"\nEjemplo: #paquete "Mis stickers" "Juan"\n'
  + 'Con el nombre de quien hace el sticker como autor: #paquete "Mis stickers" +n\n'
  + 'Sin autor: #paquete "Mis stickers"\n'
  + 'Vuelve a los de siempre con: #paquete reset';

function setPack(reply, body) {
  const rest = body.trim().slice('#paquete'.length).trim();
  if (rest.toLowerCase() === 'reset') {
    setSetting('packName', null);
    setSetting('packAuthor', null);
    return reply('Listo, los stickers nuevos vuelven a salir con el paquete y el autor de siempre.');
  }
  const withCreator = rest.match(/^[“"]([^“”"]+)[”"]\s+\+n\s*$/i);
  if (withCreator) {
    const name = withCreator[1].trim();
    if (!name) return reply('El nombre no puede quedar vacío.');
    if (name.length > MAX_PACK_TEXT) return reply(`El nombre puede tener hasta ${MAX_PACK_TEXT} letras.`);
    setSetting('packName', name);
    setSetting('packAuthor', null);
    return reply(`Listo, los stickers nuevos van a salir con:\nPaquete: ${name}\nAutor: el nombre de quien hace el sticker`);
  }
  const onlyName = rest.match(/^[“"]([^“”"]+)[”"]\s*$/);
  if (onlyName) {
    const name = onlyName[1].trim();
    if (!name) return reply('El nombre no puede quedar vacío.');
    if (name.length > MAX_PACK_TEXT) return reply(`El nombre puede tener hasta ${MAX_PACK_TEXT} letras.`);
    setSetting('packName', name);
    setSetting('packAuthor', '');
    return reply(`Listo, los stickers nuevos van a salir con:\nPaquete: ${name}\nSin autor`);
  }
  const match = rest.match(/^[“"]([^“”"]+)[”"]\s+[“"]([^“”"]+)[”"]\s*$/);
  if (!match) return reply(PACK_USAGE);
  const [name, author] = [match[1].trim(), match[2].trim()];
  if (!name || !author) return reply('El nombre y el autor no pueden quedar vacíos.');
  if (name.length > MAX_PACK_TEXT || author.length > MAX_PACK_TEXT) {
    return reply(`El nombre y el autor pueden tener hasta ${MAX_PACK_TEXT} letras cada uno.`);
  }
  setSetting('packName', name);
  setSetting('packAuthor', author);
  return reply(`Listo, los stickers nuevos van a salir con:\nPaquete: ${name}\nAutor: ${author}`);
}

function durationStatus() {
  const own = stickerSeconds(true);
  const forAll = getSetting('longForAll') === true;
  return [
    '*Duración de los stickers de video*',
    `• Dueño: hasta ${own} s`,
    `• Usuarios: hasta ${stickerSeconds(false)} s`,
    '',
    '*Comandos*',
    `• #duracion <segundos>: cambia la del dueño (de ${STICKER_SECONDS.min} a ${STICKER_SECONDS.max})`,
    forAll
      ? `• #duracion todos off: los usuarios vuelven a ${STICKER_SECONDS.member} s`
      : `• #duracion todos on: los usuarios también llegan a ${own} s`,
    '',
    'Los stickers largos salen con menos calidad para que no pasen de 1 MB.',
  ].join('\n');
}

function setDuration(reply, arg, arg2) {
  if (!arg) return reply(durationStatus());
  if (arg === 'todos') {
    if (arg2 !== 'on' && arg2 !== 'off') return reply(durationStatus());
    const on = arg2 === 'on';
    if ((getSetting('longForAll') === true) === on) {
      return reply(on
        ? `Los usuarios ya podían hacer stickers de hasta ${stickerSeconds(false)} s, igual que el dueño.`
        : `Los usuarios ya estaban en ${stickerSeconds(false)} s.`);
    }
    setSetting('longForAll', on);
    return reply(on
      ? `Listo. Ahora los usuarios también pueden hacer stickers de video de hasta ${stickerSeconds(false)} s.\n\nPara regresarlos a ${STICKER_SECONDS.member} s: #duracion todos off`
      : `Listo. Los stickers de video de los usuarios vuelven a durar hasta ${stickerSeconds(false)} s.\n\nPara darles la duración del dueño: #duracion todos on`);
  }
  const n = /^\d+s?$/.test(arg) ? parseInt(arg, 10) : NaN;
  if (!(n >= STICKER_SECONDS.min && n <= STICKER_SECONDS.max)) {
    return reply(`Escribe un número de ${STICKER_SECONDS.min} a ${STICKER_SECONDS.max}.\nEjemplo: #duracion 20`);
  }
  setSetting('stickerSeconds', n);
  return reply([
    'Listo, cambié la duración:',
    `• Dueño: hasta ${n} s`,
    `• Usuarios: hasta ${stickerSeconds(false)} s`,
  ].join('\n'));
}

const handler = async (message, sock, reply, isGroup, body) => {
  if (body.trim().split(/\s+/, 1)[0].toLowerCase() === '#paquete') return setPack(reply, body);
  const [cmd, arg, arg2] = body.trim().toLowerCase().split(/\s+/);
  if (cmd === '#duracion' || cmd === '#duración') return setDuration(reply, arg, arg2);
  const groupCmd = { '#listagrupos': listGroups, '#listgrupos': listGroups, '#permitir': permit, '#quitar': remove }[cmd];
  if (groupCmd) {
    try {
      return await groupCmd(sock, reply, message, isGroup, arg);
    } catch (e) {
      logger.error(`Error en ${cmd}: ${e?.stack || e}`);
      return reply('No pude ver los grupos del bot. Prueba otra vez.');
    }
  }
  const opt = OPTIONS[cmd];
  if (arg === 'on' || arg === 'off') {
    if ((getSetting(opt.key) !== false) === (arg === 'on')) return reply(opt.already[arg]);
    setSetting(opt.key, arg === 'on');
    return reply(opt[arg]);
  }
  return reply(`${opt.status(getSetting(opt.key) !== false)}\nUsa "${cmd} on" o "${cmd} off".`);
};

module.exports = {
  command: '#grupos',
  aliases: ['#privado', '#limite', '#listagrupos', '#listgrupos', '#permitir', '#quitar', '#paquete', '#duracion', '#duración'],
  ownerOnly: true,
  handler,
};
