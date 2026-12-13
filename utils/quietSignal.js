'use strict';

const logger = require('./logger');

const HIDDEN = [
  'Closing session',
  'Opening session',
  'Removing old closed session',
  'Closing open session',
  'Closing stale open session',
  'Session already closed',
  'Session already open',
  'Decrypted message with closed session',
  'Migrating session',
];

const TO_FILE = [
  'Failed to decrypt message with any known session',
  'Session error',
];

function installQuietSignal() {
  for (const level of ['log', 'info', 'warn', 'error']) {
    const original = console[level].bind(console);
    console[level] = (...args) => {
      const first = typeof args[0] === 'string' ? args[0] : '';
      if (HIDDEN.some((p) => first.startsWith(p))) return;
      if (TO_FILE.some((p) => first.startsWith(p))) {
        logger.log({ level: 'error', message: `libsignal: ${first.split('\n')[0]}`, fileOnly: true });
        return;
      }
      original(...args);
    };
  }
}

module.exports = { installQuietSignal };
