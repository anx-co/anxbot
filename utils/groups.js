'use strict';

// Ayudas para saber quién es quién en un grupo (admins, el bot, un remitente).

const digits = (j) => String(j || '').split('@')[0].split(':')[0].replace(/\D/g, '');
const idsOf = (p) => [p.id, p.lid, p.phoneNumber, p.jid].map(digits).filter(Boolean);
const isAdminP = (p) => !!p && (p.admin === 'admin' || p.admin === 'superadmin');

function findParticipant(meta, jids) {
  const wanted = jids.map(digits).filter(Boolean);
  return meta.participants.find((p) => idsOf(p).some((d) => wanted.includes(d)));
}

const botParticipant = (meta, sock) => findParticipant(meta, [sock.user?.id, sock.user?.lid]);
const senderParticipant = (meta, key) => findParticipant(meta, [key.participant, key.participantAlt, key.senderPn]);

module.exports = { digits, idsOf, isAdminP, findParticipant, botParticipant, senderParticipant };
