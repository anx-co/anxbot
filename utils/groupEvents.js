'use strict';

// Engancha una sola vez por socket los eventos de grupos que usan los plugins (bienvenida).
// Se vuelve a pedir el plugin en cada evento, así #actualizar siempre usa la versión nueva.

const logger = require('./logger');

const attached = new WeakSet();

function attach(sock) {
  if (!sock || attached.has(sock)) return;
  attached.add(sock);
  sock.ev.on('group-participants.update', (update) => {
    try {
      Promise.resolve(require('../plugins/bienvenida').onParticipants(sock, update)).catch((e) => logger.warn(`bienvenida: ${e.message}`));
    } catch (e) {
      logger.warn(`bienvenida: ${e.message}`);
    }
  });
}

module.exports = { attach };
