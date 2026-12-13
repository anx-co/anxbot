'use strict';

// #id → muestra cómo te ve el bot y si te reconoce como dueño (lo puede usar cualquiera).
// Si dice "Dueño: no", copia el número "ID" en config/owners.json (ej. ["573001234567","1234567890123"]).

const { OWNERS } = require('../config/owner');

const digits = (j) => String(j || '').split('@')[0].split(':')[0].replace(/\D/g, '');

async function handler(message, sock, reply, isGroup, body, owner) {
  const k = message.key;
  const ids = [k.participant, k.participantAlt, k.remoteJid, k.remoteJidAlt, k.senderPn]
    .filter(Boolean).map((j) => String(j).replace(/:\d+@/, '@'));
  return reply([
    '*Diagnóstico*',
    `Dueño: ${owner ? 'sí ✅' : 'no ❌'}`,
    `IDs que veo de ti: ${[...new Set(ids)].join(', ') || 'ninguno'}`,
    `Números para owners.json: ${[...new Set(ids.map(digits).filter(Boolean))].join(', ')}`,
    `Dueños registrados: ${OWNERS.length ? OWNERS.join(', ') : 'ninguno'}`,
    owner ? '' : 'Agrega uno de esos números a config/owners.json y reinicia el bot.',
  ].filter(Boolean).join('\n'));
}

module.exports = { command: '#id', aliases: ['#miid', '#diagnostico'], handler };
