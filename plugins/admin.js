'use strict';

// Administración de grupos: expulsar, agregar, admins, enlace, etiquetar, abrir/cerrar, nombre, descripción.
// Los puede usar un admin del grupo (o el dueño del bot). El bot tiene que ser admin del grupo.

const logger = require('../utils/logger');
const { argsOf, commandOf, contextOf, quotedOf, quotedText, digits } = require('../utils/extra');

const ACTIONS = {
  '#kick': 'kick', '#expulsar': 'kick', '#sacar': 'kick',
  '#add': 'add', '#agregar': 'add', '#añadir': 'add',
  '#promote': 'promote', '#daradmin': 'promote',
  '#demote': 'demote', '#quitaradmin': 'demote',
  '#link': 'link', '#enlace': 'link',
  '#revoke': 'revoke', '#resetlink': 'revoke',
  '#hidetag': 'hidetag', '#notificar': 'hidetag',
  '#tagall': 'tagall', '#todos': 'tagall', '#invocar': 'tagall',
  '#grupo': 'grupo', '#group': 'grupo', '#abrir': 'abrir', '#cerrar': 'cerrar',
  '#setnombre': 'setname', '#setname': 'setname',
  '#setdesc': 'setdesc',
  '#infogrupo': 'info', '#groupinfo': 'info',
  '#eliminar': 'delete', '#del': 'delete',
};

const idsOf = (p) => [p.id, p.lid, p.phoneNumber, p.jid].map(digits).filter(Boolean);
const isAdminP = (p) => p.admin === 'admin' || p.admin === 'superadmin';

function findParticipant(meta, jids) {
  const wanted = jids.map(digits).filter(Boolean);
  return meta.participants.find((p) => idsOf(p).some((d) => wanted.includes(d)));
}

/** A quién se refiere el comando: menciones, mensaje citado o números escritos. */
function targetsOf(message, body) {
  const ctx = contextOf(message);
  const out = new Set(ctx?.mentionedJid || []);
  if (!out.size && ctx?.participant && ctx?.quotedMessage) out.add(ctx.participant);
  if (!out.size) {
    for (const m of argsOf(body).replace(/[\s+()-]/g, ' ').matchAll(/\b\d{7,15}\b/g)) out.add(`${m[0]}@s.whatsapp.net`);
  }
  return [...out];
}

const textArg = (message, body) => argsOf(body) || quotedText(message);

async function handler(message, sock, reply, isGroup, body, owner) {
  const action = ACTIONS[commandOf(body)];
  if (!action) return;
  if (!isGroup) return reply('Este comando solo funciona en grupos.');
  const chat = message.key.remoteJid;

  let meta;
  try {
    meta = await sock.groupMetadata(chat);
  } catch (e) {
    logger.error(`admin: no pude leer el grupo: ${e.message}`);
    return reply('No pude leer los datos del grupo. Prueba otra vez.');
  }

  const sender = [message.key.participant, message.key.participantAlt, message.key.senderPn];
  const me = findParticipant(meta, [sock.user?.id, sock.user?.lid]);
  const senderP = findParticipant(meta, sender);
  const senderIsAdmin = owner || (senderP && isAdminP(senderP));
  const botIsAdmin = !!(me && isAdminP(me));

  // Comandos que puede usar cualquiera del grupo
  if (action === 'info') {
    const admins = meta.participants.filter(isAdminP).length;
    const created = meta.creation ? new Date(meta.creation * 1000).toLocaleDateString('es') : 'desconocida';
    return reply([
      `*${meta.subject}*`,
      `• Miembros: ${meta.participants.length}`,
      `• Admins: ${admins}`,
      `• Creado: ${created}`,
      `• Mensajes: ${meta.announce ? 'solo admins' : 'todos'}`,
      meta.desc ? `\n${meta.desc}` : '',
    ].filter(Boolean).join('\n'));
  }

  if (!senderIsAdmin) return reply('Solo los admins del grupo pueden usar este comando.');
  const needsBotAdmin = !['tagall', 'hidetag'].includes(action);
  if (needsBotAdmin && !botIsAdmin) return reply('Necesito ser admin del grupo para hacer eso.');

  try {
    switch (action) {
      case 'kick':
      case 'promote':
      case 'demote': {
        const raw = targetsOf(message, body);
        if (!raw.length) return reply(`Menciona a la persona o responde a su mensaje. Ejemplo: ${commandOf(body)} @persona`);
        const ok = [];
        const skipped = [];
        for (const jid of raw) {
          const p = findParticipant(meta, [jid]);
          if (!p) { skipped.push('alguien que no está en el grupo'); continue; }
          if (action === 'kick' && (p === me || p.admin === 'superadmin')) { skipped.push('el bot o el creador del grupo'); continue; }
          if (action === 'promote' && isAdminP(p)) { skipped.push('alguien que ya es admin'); continue; }
          if (action === 'demote' && !isAdminP(p)) { skipped.push('alguien que no es admin'); continue; }
          if (action === 'demote' && p.admin === 'superadmin') { skipped.push('el creador del grupo'); continue; }
          ok.push(p.id);
        }
        if (ok.length) {
          await sock.groupParticipantsUpdate(chat, ok, { kick: 'remove', promote: 'promote', demote: 'demote' }[action]);
        }
        const verb = { kick: 'Expulsé a', promote: 'Ahora es admin:', demote: 'Ya no es admin:' }[action];
        const lines = [];
        if (ok.length) lines.push(`${verb} ${ok.length} persona(s).`);
        if (skipped.length) lines.push(`No pude con: ${[...new Set(skipped)].join(', ')}.`);
        return reply(lines.join('\n'));
      }

      case 'add': {
        const numbers = [...argsOf(body).replace(/[\s+()-]/g, ' ').matchAll(/\b\d{7,15}\b/g)].map((m) => m[0]);
        if (!numbers.length) return reply('Escribe el número con código de país. Ejemplo: #add 573001234567');
        const lines = [];
        for (const n of numbers) {
          const jid = `${n}@s.whatsapp.net`;
          const res = await sock.groupParticipantsUpdate(chat, [jid], 'add');
          const status = String(res?.[0]?.status || '');
          if (status === '200') lines.push(`✅ ${n} agregado.`);
          else if (status === '409') lines.push(`ℹ️ ${n} ya está en el grupo.`);
          else if (status === '403' || status === '408') {
            try {
              const code = await sock.groupInviteCode(chat);
              await sock.sendMessage(jid, { text: `Te invitan al grupo *${meta.subject}*:\nhttps://chat.whatsapp.com/${code}` });
              lines.push(`📨 ${n} no deja que lo agreguen; le mandé la invitación por privado.`);
            } catch {
              lines.push(`❌ ${n} no deja que lo agreguen.`);
            }
          } else lines.push(`❌ No pude agregar a ${n} (código ${status || 'desconocido'}).`);
        }
        return reply(lines.join('\n'));
      }

      case 'link':
        return reply(`https://chat.whatsapp.com/${await sock.groupInviteCode(chat)}`);

      case 'revoke': {
        await sock.groupRevokeInvite(chat);
        return reply(`Enlace restablecido:\nhttps://chat.whatsapp.com/${await sock.groupInviteCode(chat)}`);
      }

      case 'tagall': {
        const note = argsOf(body);
        const list = meta.participants.map((p) => p.id);
        const text = `${note ? `*${note}*\n\n` : ''}${meta.participants.map((p, i) => `${i + 1}. @${digits(p.id)}`).join('\n')}`;
        return await sock.sendMessage(chat, { text, mentions: list }, { quoted: message });
      }

      case 'hidetag': {
        const text = textArg(message, body);
        if (!text) return reply('Escribe el mensaje o responde a uno. Ejemplo: #hidetag Buenos días');
        return await sock.sendMessage(chat, { text, mentions: meta.participants.map((p) => p.id) });
      }

      case 'grupo': {
        const opt = argsOf(body).toLowerCase();
        if (opt === 'abrir' || opt === 'open') return await openClose(sock, chat, reply, true);
        if (opt === 'cerrar' || opt === 'close') return await openClose(sock, chat, reply, false);
        return reply('Usa: #grupo abrir  o  #grupo cerrar');
      }
      case 'abrir': return await openClose(sock, chat, reply, true);
      case 'cerrar': return await openClose(sock, chat, reply, false);

      case 'setname': {
        const name = textArg(message, body);
        if (!name) return reply('Escribe el nombre nuevo. Ejemplo: #setnombre Mi grupo');
        if (name.length > 100) return reply('El nombre puede tener hasta 100 letras.');
        await sock.groupUpdateSubject(chat, name);
        return reply('Nombre del grupo cambiado.');
      }

      case 'setdesc': {
        const desc = textArg(message, body);
        if (!desc) return reply('Escribe la descripción nueva. Ejemplo: #setdesc Reglas del grupo...');
        await sock.groupUpdateDescription(chat, desc);
        return reply('Descripción cambiada.');
      }

      case 'delete': {
        const q = quotedOf(message);
        if (!q?.ctx?.stanzaId) return reply('Responde al mensaje que quieres borrar con #eliminar.');
        const fromBot = digits(q.ctx.participant) && me && idsOf(me).includes(digits(q.ctx.participant));
        await sock.sendMessage(chat, {
          delete: { remoteJid: chat, fromMe: !!fromBot, id: q.ctx.stanzaId, participant: q.ctx.participant },
        });
        return;
      }
    }
  } catch (e) {
    logger.error(`Error en ${action}: ${e?.stack || e}`);
    return reply('No pude hacerlo. Revisa que yo sea admin y vuelve a intentar.');
  }
}

async function openClose(sock, chat, reply, open) {
  await sock.groupSettingUpdate(chat, open ? 'not_announcement' : 'announcement');
  return reply(open ? 'Grupo abierto: todos pueden escribir.' : 'Grupo cerrado: solo los admins pueden escribir.');
}

module.exports = {
  command: '#kick',
  aliases: Object.keys(ACTIONS).filter((c) => c !== '#kick'),
  handler,
};
