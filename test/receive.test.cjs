'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const indexSource = fs.readFileSync(path.join(root, 'index.js'), 'utf8');
const idle = () => new Promise(resolve => setImmediate(resolve));
const noop = () => {};
const firstChat = '100@s.whatsapp.net';
const otherChat = '200@s.whatsapp.net';

function message(id, chat = firstChat, time = Date.now()) {
  return {
    key: { id, remoteJid: chat, fromMe: false },
    message: { conversation: '#s' },
    messageTimestamp: Math.floor(time / 1000),
  };
}

async function startBot(onCommand = noop) {
  const { makeEventBuffer } = await import('@whiskeysockets/baileys');
  const startTime = Date.now();
  let now = startTime;
  let reconnect;
  let socket;
  const handled = [];
  const sent = [];
  const errors = [];
  const plugin = {
    command: '#s',
    handler(msg, sock) {
      handled.push(msg.key);
      return onCommand(msg, sock);
    },
  };
  const baileys = {
    default() {
      socket = {
        ev: makeEventBuffer({ debug: noop, trace: noop, warn: noop }), ws: new EventEmitter(),
        sendMessage(jid, content) { sent.push({ socket: this, jid, content }); },
        relayMessage(jid, content) { sent.push({ socket: this, jid, content }); },
        groupMetadata: () => new Promise(() => {}),
      };
      return socket;
    },
    Browsers: { ubuntu: noop },
    DisconnectReason: { connectionLost: 408, loggedOut: 401, restartRequired: 515 },
    makeCacheableSignalKeyStore: noop,
    useMultiFileAuthState: async () => ({ state: { creds: { registered: true } }, saveCreds: noop }),
    fetchLatestBaileysVersion: async () => ({ version: [2, 0, 0] }),
  };
  const modules = {
    fs: { unlinkSync: noop, rmSync: noop },
    path,
    pino: () => ({}),
    'qrcode-terminal': {},
    './config/settings': { isChatAllowed: () => true, getSetting: () => false },
    './config/owner': { OWNERS: [], isOwnerMessage: () => false },
    './utils/baileys': { loadBaileys: async () => baileys },
    './utils/common': require('../utils/common'),
    './utils/ffmpegQueue': { installFluentFfmpegQueue: noop },
    './utils/groupCache': require('../utils/groupCache'),
    './utils/linkMedia': { findLink: () => false },
    './utils/logger': { info: noop, warn: noop, error: msg => errors.push(msg) },
    './utils/pendingProgress': { installPendingProgress: noop },
    './utils/quietSignal': { installQuietSignal: noop },
    './utils/rateLimit': {
      checkRateLimit: () => ({ limited: false }), HEAVY_COMMANDS: new Set(), STICKER_COMMANDS: new Set(),
    },
    './utils/sendLimiter': require('../utils/sendLimiter'),
    './utils/soundSticker': { installSoundStickerSupport: noop, rememberSoundSticker: noop },
    './utils/tempCleaner': { startTempCleaner: noop },
  };
  vm.runInNewContext(indexSource, {
    __dirname: root,
    require(id) {
      if (id.startsWith('./plugins/')) return id === './plugins/stickers' ? plugin : {};
      if (!Object.hasOwn(modules, id)) throw new Error(`Dependencia sin simular: ${id}`);
      return modules[id];
    },
    Date: class extends Date { static now() { return now; } },
    process: { env: {}, on: noop },
    console: { log: noop },
    setTimeout(fn) { reconnect = fn; return 1; },
    clearTimeout: noop,
  }, { filename: 'index.js' });
  await idle();
  function checkConnection() {
    assert.deepEqual(errors, []);
    socket.ev.emit('connection.update', { connection: 'open' });
  }
  function disconnect(statusCode) {
    socket.ev.emit('connection.update', { connection: 'close', lastDisconnect: { error: { statusCode } } });
    socket.ev.destroy();
    if (statusCode === 401) assert.match(errors.shift(), /cerró la sesión/);
  }
  async function reopenAfter(ms) {
    const previous = socket;
    now += ms;
    reconnect();
    await idle();
    checkConnection();
    assert.notEqual(previous, socket);
  }
  checkConnection();
  return {
    handled,
    sent,
    disconnect,
    reopenAfter,
    startTime,
    get socket() { return socket; },
    async deliver(type, ...messages) {
      socket.ev.emit('messages.upsert', { messages, type });
      await idle();
      assert.deepEqual(errors, []);
    },
    async reconnectAfter(ms, statusCode = 408) {
      disconnect(statusCode);
      await reopenAfter(ms);
    },
  };
}

test('un 428 conserva el comando almacenado en el búfer hasta la reconexión', async () => {
  const sockets = [];
  const bot = await startBot((msg, sock) => sockets.push(sock));
  const command = message('buffered');
  bot.socket.ev.buffer();
  await bot.deliver('notify', command);
  bot.disconnect(428);
  await idle();
  assert.deepEqual(bot.handled, []);
  await bot.reopenAfter(5_000);
  await idle();
  assert.deepEqual(bot.handled, [command.key]);
  assert.equal(sockets[0], bot.socket);
  await bot.deliver('append', command);
  assert.deepEqual(bot.handled, [command.key]);
});

for (const statusCode of [428, 401]) {
  test(`un envío pendiente después de un cierre ${statusCode} respeta la sesión`, async () => {
    const bot = await startBot();
    const previous = bot.socket;
    const content = { sticker: Buffer.from('resultado') };
    bot.disconnect(statusCode);
    const sending = previous.sendMessage(firstChat, content);
    await idle();
    assert.deepEqual(bot.sent, []);
    await bot.reopenAfter(5_000);
    await sending;
    const expected = statusCode === 428 ? [{ socket: bot.socket, jid: firstChat, content }] : [];
    assert.deepEqual(bot.sent, expected);
  });
}

for (const type of ['notify', 'append']) {
  test(`el comando recuperado con ${type} después de un aviso cifrado se ejecuta una sola vez`, async () => {
    const bot = await startBot();
    const command = message('retry');
    await bot.deliver('notify', { ...command, message: null, messageStubType: 2 });
    assert.equal(bot.handled.length, 0);
    await bot.deliver(type, command);
    await bot.deliver('notify', command);
    assert.deepEqual(bot.handled, [command.key]);
  });
}

test('dos chats pueden enviar comandos con el mismo identificador', async () => {
  const bot = await startBot();
  const first = message('shared');
  const second = message('shared', otherChat);
  await bot.deliver('notify', first, second);
  assert.deepEqual(bot.handled, [first.key, second.key]);
});

test('tras una desconexión larga se reciben los comandos pendientes del proceso actual', async () => {
  const bot = await startBot();
  await bot.reconnectAfter(20 * 60_000);
  const duringOutage = message('offline', firstChat, bot.startTime + 60_000);
  const beforeStartup = message('stale', firstChat, bot.startTime - 180_000);
  await bot.deliver('append', beforeStartup, duringOutage);
  assert.deepEqual(bot.handled, [duringOutage.key]);
});

test('un grupo sin metadatos disponibles puede ejecutar un comando', async () => {
  const bot = await startBot();
  const command = message('group', '123@g.us');
  command.key.participant = firstChat;
  await bot.deliver('notify', command);
  assert.deepEqual(bot.handled, [command.key]);
});

for (const [statusCode, scenario] of [
  [408, 'una reconexión continúa el lote en el socket de la misma cuenta'],
  [401, 'una desvinculación descarta el lote anterior antes de usar la nueva cuenta'],
]) {
  test(scenario, async () => {
    let resume;
    const pause = new Promise(resolve => { resume = resolve; });
    const sockets = [];
    const bot = await startBot((msg, socket) => {
      sockets.push(socket);
      if (msg.key.id === 'first') return pause;
    });
    const previous = bot.socket;
    const first = message('first');
    const second = message('second');
    await bot.deliver('notify', first, second);
    assert.deepEqual(bot.handled, [first.key]);
    assert.equal(sockets[0], previous);

    await bot.reconnectAfter(5_000, statusCode);
    resume();
    await idle();
    if (statusCode === 401) {
      assert.deepEqual(bot.handled, [first.key]);
      await bot.deliver('notify', second);
    }
    assert.deepEqual(bot.handled, [first.key, second.key]);
    assert.equal(sockets[1], bot.socket);
  });
}
