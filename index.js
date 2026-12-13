'use strict';

const fs = require('fs');
const path = require('path');
const pino = require('pino');
const qrcode = require('qrcode-terminal');
const logger = require('./utils/logger');
require('./utils/quietSignal').installQuietSignal();
const { getMessageContent, isDualUploadCopy } = require('./utils/common');
const { loadBaileys } = require('./utils/baileys');
const { checkRateLimit, rateLimitMessage, HEAVY_COMMANDS, STICKER_COMMANDS } = require('./utils/rateLimit');
const { isOwner, isOwnerMessage, addOwner, OWNERS, phoneFromLid } = require('./config/owner');
const stats = require('./utils/stats');
const groupList = require('./utils/groupList');
const groupEvents = require('./utils/groupEvents');
const subbots = require('./utils/subbots');
const stickerStore = require('./utils/stickerStore');
const { isChatAllowed, getSetting } = require('./config/settings');
const { findLink } = require('./utils/linkMedia');
const { installSoundStickerSupport, rememberSoundSticker } = require('./utils/soundSticker');
const { installSendLimiter } = require('./utils/sendLimiter');
const { installGroupCache, cachedGroupMetadata, getCachedGroupMetadata } = require('./utils/groupCache');
const { startTempCleaner } = require('./utils/tempCleaner');
const { installFluentFfmpegQueue, runWithPriority } = require('./utils/ffmpegQueue');
installFluentFfmpegQueue();

// --- Una sola copia del bot ---
// Dos copias abiertas con la misma sesión de WhatsApp se pelean y WhatsApp acaba cerrando la sesión.
const LOCK_FILE = path.join(__dirname, 'bot.lock');
const ALREADY_RUNNING_EXIT_CODE = 65;
(function acquireLock() {
  const alive = (pid) => {
    try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
  };
  const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  // Si venimos de un reinicio automático, esperamos a que la copia anterior termine de cerrarse.
  const parent = Number(process.env.BOT_WAIT_PID) || 0;
  for (let i = 0; parent && i < 50 && alive(parent); i++) wait(200);
  try {
    const pid = Number(fs.readFileSync(LOCK_FILE, 'utf8').trim());
    const bootMs = Date.now() - require('os').uptime() * 1000;
    const stale = fs.statSync(LOCK_FILE).mtimeMs < bootMs - 5000; // el lock es de antes de encender el equipo
    if (pid && pid !== process.pid && !stale && alive(pid)) {
      console.log(`\nYa hay otra copia del bot abierta (proceso ${pid}). Ciérrala antes de abrir esta; si no, WhatsApp cierra la sesión.`);
      process.exit(ALREADY_RUNNING_EXIT_CODE);
    }
  } catch {}
  try { fs.writeFileSync(LOCK_FILE, String(process.pid)); } catch {}
  process.on('exit', () => {
    try { if (fs.readFileSync(LOCK_FILE, 'utf8').trim() === String(process.pid)) fs.unlinkSync(LOCK_FILE); } catch {}
  });
})();

const PLUGIN_NAMES = ['stickers', 'toimg', 'tomp4', 'namesticker', 'recortar', 'owner',
  'admin', 'tx', 'descargas', 'imagenes', 'audios', 'menu', 'control', 'info', 'top', 'aviso', 'antilink', 'actividad', 'ownersadmin', 'rendimiento', 'subbot', 'rstikers', 'experimentales', 'recordatorio', 'bienvenida', 'swebp', 'enlinea', 'logcanal'];
// Utilidades sin estado que sí se pueden recargar con #actualizar (las demás guardan estado de la conexión).
const RELOADABLE_UTILS = ['common', 'extra', 'linkMedia', 'ffmpegBin'];

function buildCommands(fresh) {
  let names = PLUGIN_NAMES;
  if (fresh) {
    names = fs.readdirSync(path.join(__dirname, 'plugins')).filter((f) => f.endsWith('.js')).map((f) => f.slice(0, -3));
    for (const n of names) delete require.cache[require.resolve(`./plugins/${n}`)];
    for (const n of RELOADABLE_UTILS) delete require.cache[require.resolve(`./utils/${n}`)];
  }
  const map = new Map();
  for (const name of names) {
    const plugin = require(`./plugins/${name}`);
    for (const c of [plugin.command, ...(plugin.aliases || [])]) map.set(c, plugin);
  }
  return map;
}

let commands = buildCommands(false);

function reloadCommands() {
  try {
    const fresh = buildCommands(true);
    commands = fresh;
    logger.info(`Comandos recargados (${fresh.size}).`);
    return { ok: true, count: fresh.size };
  } catch (e) {
    logger.error(`No se pudieron recargar los comandos: ${e?.stack || e}`);
    return { ok: false, error: e?.message || String(e) };
  }
}

const STOP_EXIT_CODE = 64; // start.sh / iniciar.bat no vuelven a abrir el bot con este código

function shutdown(code, spawnAgain) {
  logger.info(spawnAgain ? 'Reiniciando el bot...' : 'Bot detenido por el dueño.');
  setTimeout(() => {
    if (spawnAgain && process.env.BOT_SUPERVISED !== '1') {
      // Abierto con "node index.js" directo: nadie lo reabre, así que se reabre solo.
      try {
        require('child_process').spawn(process.execPath, process.argv.slice(1), { detached: true, stdio: 'inherit', cwd: __dirname, env: { ...process.env, BOT_WAIT_PID: String(process.pid) } }).unref();
      } catch (e) { logger.error(`No se pudo reabrir el bot: ${e.message}`); }
    }
    process.exit(code);
  }, 1500);
}

// Para plugins con tareas programadas (recordatorios): qué sesión es un socket y cómo volver a encontrarla.
function sidOf(sock) {
  if (sock === activeSession.sock) return 'main';
  return subbots.list().find((s) => subbots.get(s.key)?.sock === sock)?.key || 'main';
}
function getSock(sid) {
  if (!sid || sid === 'main') return activeSession.connected ? activeSession.sock : null;
  const sub = subbots.get(sid);
  return sub?.session?.connected ? sub.sock : null;
}

global.__bot = {
  sidOf,
  getSock,
  subbots,
  reload: reloadCommands,
  restart: () => shutdown(0, true),
  stop: () => shutdown(STOP_EXIT_CODE, false),
};

const RESTART_FILE = path.join(__dirname, 'config', 'restart.json');
let subbotsLoaded = false;

// Si el dueño usó #reiniciar, cuando el bot vuelve a conectarse avisa en el mismo chat.
function announceRestart(sock) {
  let info;
  try {
    info = JSON.parse(fs.readFileSync(RESTART_FILE, 'utf8'));
    fs.unlinkSync(RESTART_FILE);
  } catch { return; }
  if (!info?.chat || Date.now() - info.ts > 10 * 60 * 1000) return;
  setTimeout(() => {
    sock.sendMessage(info.chat, { text: '✅ El bot se ha reiniciado con éxito y está listo para seguir usándose.' })
      .catch((e) => logger.warn(`No pude avisar del reinicio: ${e.message}`));
  }, 2500);
}

const AUTH_DIR = path.join(__dirname, 'baileys_auth_info');
const QR_FILE = path.join(__dirname, 'qr.txt');
let pairingNumber = (process.env.PAIRING_NUMBER || '').replace(/\D/g, '');
let pairingAsked = !!pairingNumber;
let sessionReset = false;
let wasConnected = false;

function isLinked(creds) {
  return !!(creds.registered || creds.account);
}

function confirmWithEnter(rl) {
  return new Promise((resolve) => {
    const done = (ok) => {
      rl.off('line', onLine);
      rl.off('SIGINT', onCancel);
      resolve(ok);
    };
    const onLine = () => done(true);
    const onCancel = () => {
      rl.setPrompt('');
      rl.write(null, { ctrl: true, name: 'u' });
      done(false);
    };
    rl.on('line', onLine);
    rl.on('SIGINT', onCancel);
    rl.setPrompt('Presiona Enter para confirmar o Ctrl + C para escribirlo otra vez. ');
    rl.prompt();
  });
}

function askPairingNumber() {
  if (!process.stdin.isTTY) return Promise.resolve('');
  const readline = require('readline');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const question = (q) => new Promise((resolve) => rl.question(q, (a) => resolve(String(a || '').trim())));
  const askMode = async () => {
    console.log('\n¿Cómo quieres vincular el bot?');
    console.log('1. Con código');
    console.log('2. Con QR');
    const mode = await question('Escribe 1 o 2: ');
    if (mode === '1' || mode === '2') return mode;
    console.log('Opción no válida.');
    return askMode();
  };
  const askNumber = async () => {
    console.log('\nEscribe el número de WhatsApp del bot todo junto, sin espacios y con el código de país.');
    console.log('Ejemplo: 50212345678 o +50212345678.');
    const num = (await question('Número: ')).replace(/\D/g, '');
    if (num.length >= 8 && num.length <= 15) return confirmNumber(num);
    console.log('Número no válido. Escríbelo todo junto con el código de país, por ejemplo 50212345678 o +50212345678.');
    return askNumber();
  };
  const confirmNumber = async (num) => {
    console.log(`\n¿Estás seguro de que +${num} es el número que vas a vincular?`);
    console.log('Si te equivocaste, el código no va a funcionar y vas a tener que cerrar el bot y empezar otra vez.');
    return (await confirmWithEnter(rl)) ? num : askNumber();
  };
  return askMode()
    .then((mode) => (mode === '1' ? askNumber() : ''))
    .finally(() => rl.close());
}

function askOwnerNumber() {
  if (!process.stdin.isTTY || OWNERS.length) return Promise.resolve();
  const readline = require('readline');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  console.log('\nAhora escribe TU número personal, el del dueño del bot. No es para vincular: sirve para que el bot te reconozca y puedas usar los comandos de dueño.');
  console.log('Después de esto aparece el QR o el código para vincular.');
  console.log('Escríbelo todo junto, sin espacios y con el código de país. Ejemplo: 50212345678 o +50212345678.');
  const ask = () => new Promise((resolve) => {
    rl.question('Número del dueño: ', (answer) => {
      const num = String(answer || '').replace(/\D/g, '');
      if (!num) return resolve(ask());
      if (num.length < 8 || num.length > 15) {
        console.log('Número no válido. Escríbelo todo junto con el código de país, por ejemplo 50212345678 o +50212345678.');
        return resolve(ask());
      }
      resolve(confirm(num));
    });
  });
  const confirm = async (num) => {
    console.log(`\n¿Estás seguro de que +${num} es tu número de WhatsApp?`);
    console.log('Si no es tu número, el bot no te va a reconocer como dueño y vas a tener que esperar entre comandos como los demás.');
    console.log('Además, la persona que tenga ese número podrá usar el bot sin límites.');
    if (!(await confirmWithEnter(rl))) return ask();
    try {
      addOwner(num);
      console.log(`Dueño guardado: ${num}`);
    } catch (e) {
      console.log(`No se pudo guardar el dueño: ${e.message}`);
    }
  };
  return ask().finally(() => rl.close());
}

// Mensajes enviados con el bot apagado: NO se procesan. Al arrancar solo se aceptan los de los últimos
// STARTUP_GRACE_S segundos (margen). Si el bot se reconecta tras un corte corto (hasta 2 min) sí recupera
// lo que llegó durante el corte. Se usa la hora de WhatsApp, así un reloj mal puesto no estorba.
const STARTUP_GRACE_S = Number(process.env.BOT_STARTUP_GRACE_S) || 15;
const RECONNECT_CATCHUP_MAX_S = 120;
let clockSkewS = 0; // reloj de este equipo menos reloj de WhatsApp, en segundos

const serverNow = () => Math.floor(Date.now() / 1000) - clockSkewS;

/** Se llama al iniciar sesión en WhatsApp: el servidor manda su hora. */
function noteServerTime(node) {
  const t = Number(node?.attrs?.t);
  if (t > 1.6e9) clockSkewS = Math.floor(Date.now() / 1000) - t;
}

/** Desde qué momento se aceptan mensajes: tras un corte corto, desde el corte; si no, solo los recién enviados. */
function baselineFor(closedAtServer) {
  const now = serverNow();
  return closedAtServer && now - closedAtServer <= RECONNECT_CATCHUP_MAX_S ? closedAtServer - 5 : now - STARTUP_GRACE_S;
}

function newCommandSession(oldestPendingTimestamp) {
  return {
    sock: null,
    connected: false,
    waiting: null,
    handledIds: new Set(),
    oldestPendingTimestamp: oldestPendingTimestamp ?? serverNow() - STARTUP_GRACE_S,
  };
}

let activeSession = newCommandSession();

// Una sesión está viva si es la principal activa o un subbot que sigue existiendo.
function isLive(session) {
  return session.sub ? session.alive : session === activeSession;
}

async function withConnectedSocket(session, run) {
  while (isLive(session) && !session.connected) {
    if (!session.waiting) {
      let wake;
      const promise = new Promise(resolve => { wake = resolve; });
      session.waiting = { promise, wake };
    }
    await session.waiting.promise;
  }
  if (isLive(session)) return run(session.sock);
}

function wakeSession(session) {
  session.waiting?.wake();
  session.waiting = null;
}

let connectionInProgress = false;
let socketClosed = true; // true solo cuando el último socket ya se cerró (no mientras espera QR o código)
let linkFailures = 0;
let hasBeenOnline = false; // ya estuvo en línea alguna vez desde que se abrió el programa
let closedAtServer = 0;    // hora de WhatsApp en que se cortó la conexión actual (0 = no hay corte)
let syncDone = false;
let syncFlushTimer = null;
let reconnectTimer = null;
let reconnectAttempts = 0;
let pairingRequested = false;

const sentIds = new Set();
function rememberSent(id) {
  if (!id) return;
  sentIds.add(id);
  if (sentIds.size > 500) sentIds.delete(sentIds.values().next().value);
}

function trackSentMessages(s) {
  const sendMessage = s.sendMessage.bind(s);
  s.sendMessage = async (jid, content, options) => {
    const sent = await sendMessage(jid, content, options);
    rememberSent(sent?.key?.id);
    return sent;
  };
  const relayMessage = s.relayMessage.bind(s);
  s.relayMessage = async (jid, msg, options) => {
    rememberSent(options?.messageId);
    const id = await relayMessage(jid, msg, options);
    rememberSent(id);
    return id;
  };
}

const COOLDOWN_RETRIES = 15;
const WAIT_REASONS = new Set(['cooldown', 'heavyCooldown']);

function limitId(key, senderId) {
  const phone = [key?.participantAlt, key?.remoteJidAlt, key?.senderPn, senderId]
    .find((jid) => typeof jid === 'string' && jid.endsWith('@s.whatsapp.net'));
  return (phone || senderId).replace(/:\d+@/, '@');
}

const MAX_LOGGED_TEXT = 100;

function describeCommand(message, body, isGroup, sourceSock) {
  let where = 'privado';
  if (isGroup) {
    const meta = getCachedGroupMetadata(message.key.remoteJid, sourceSock);
    where = `"${meta?.subject || 'grupo'}"`;
  }
  const text = body.replace(/\s+/g, ' ').slice(0, MAX_LOGGED_TEXT);
  return `En ${where}: ${text}`;
}

async function handleMessage(message, session) {
  if (!message?.message) return;
  const fromMe = !!message.key.fromMe;
  if (fromMe && sentIds.has(message.key.id)) return;
  const chatId = message.key.remoteJid;
  if (!chatId || chatId === 'status@broadcast' || chatId.endsWith('@newsletter')) return;

  const body = getMessageContent(message);
  if (!body) return;
  const cmd = body.split(/\s+/, 1)[0].toLowerCase();
  if (chatId.endsWith('@g.us') && !fromMe && !commands.has(cmd)) {
    try {
      const antilink = require('./plugins/antilink');
      const sid = (message.key.participant || chatId).replace(/:\d+@/, '@');
      if (typeof antilink.check === 'function' && await antilink.check(message, session.sock, body, isOwnerMessage(message.key, sid))) return;
    } catch (e) {
      logger.error(`antilink: ${e?.stack || e}`);
    }
  }

  const plugin = commands.get(cmd);
  if (!plugin || !firstTime(message.key, session.handledIds)) return;

  const isGroup = chatId.endsWith('@g.us');
  const senderId = (message.key.participant || chatId).replace(/:\d+@/, '@');
  const owner = session.sub ? (!fromMe && isOwnerMessage(message.key, senderId)) : (fromMe || isOwnerMessage(message.key, senderId));
  const commandLog = describeCommand(message, body, isGroup, session.sock);
  if (!owner && plugin.ownerOnly) {
    logger.warn(`${commandLog} — ignorado: no te reconozco como dueño (ID: ${senderId}). Escribe #id para ver qué número agregar a config/owners.json.`);
    return;
  }
  if (!owner && !isChatAllowed(isGroup, chatId)) return logger.info(commandLog);

  const reply = async (txt) => {
    try {
      return await session.sock.sendMessage(chatId, { text: `*[BOT ANX]* ${txt}` }, { quoted: message });
    } catch (err) {
      logger.error(`Error en reply: ${err.message}`);
    }
  };

  const checkLimit = () => checkRateLimit(limitId(message.key, senderId), {
    chatId,
    isGroup,
    heavy: HEAVY_COMMANDS.has(cmd) || (STICKER_COMMANDS.has(cmd) && !!findLink(body)),
    sticker: STICKER_COMMANDS.has(cmd),
    exempt: owner,
    full: getSetting('rateLimit') !== false,
  });
  let limit = checkLimit();
  for (let i = 0; i < COOLDOWN_RETRIES && limit.limited && WAIT_REASONS.has(limit.reason); i++) {
    await new Promise((r) => setTimeout(r, limit.remaining * 1000));
    if (!isLive(session)) return;
    limit = checkLimit();
  }
  if (limit.limited) {
    logger.info(commandLog);
    if (limit.notify) await reply(rateLimitMessage(limit));
    return;
  }


  try {
    const who = limitId(message.key, senderId);
    const phone = who.endsWith('@s.whatsapp.net') ? who.split('@')[0].replace(/\D/g, '') : (phoneFromLid(who) || '');
    stats.record({ phone, lid: who.replace(/\D/g, '').slice(0, 20), name: message.pushName, cmd });
  } catch {}

  if (plugin.logsCommand) message.commandLog = commandLog;
  else logger.info(commandLog);

  try {
    const run = () => withConnectedSocket(session, sock => plugin.handler(message, sock, reply, isGroup, body, owner));
    await (owner ? runWithPriority(run) : run());
  } catch (e) {
    logger.error(`Error ejecutando ${cmd}: ${e?.stack || e}`);
  }
}

function isRecent(message, oldestPendingTimestamp) {
  const ts = message?.messageTimestamp;
  const t = Number(typeof ts?.toNumber === 'function' ? ts.toNumber() : ts);
  return t > 0 && t >= oldestPendingTimestamp;
}

const MAX_HANDLED_IDS = 1000;

function firstTime({ remoteJid, fromMe, id }, handledIds) {
  if (!id) return true;
  const key = `${remoteJid},${fromMe ? 1 : 0},${id}`;
  if (handledIds.has(key)) return false;
  handledIds.add(key);
  if (handledIds.size > MAX_HANDLED_IDS) handledIds.delete(handledIds.values().next().value);
  return true;
}

async function handleMessagesUpsert({ messages, type }, session) {
  for (const message of messages || []) rememberSoundSticker(message);
  for (const message of messages || []) {
    try { stickerStore.collect(message, session.sock).catch(() => {}); } catch {}
  }
  if (type !== 'notify' && type !== 'append') return;
  for (const message of messages || []) {
    if (!isLive(session)) return;
    if (!isRecent(message, session.oldestPendingTimestamp)) continue; // enviado con el bot apagado
    try {
      if (!isDualUploadCopy(message)) await handleMessage(message, session);
    } catch (e) {
      logger.error(`Error procesando mensaje: ${e.message}`);
    }
  }
}

const RECONNECT_MS = 5000;

function scheduleReconnect(delay = RECONNECT_MS) {
  if (reconnectTimer) return;
  reconnectAttempts++;
  logger.info(`Reconectando en ${Math.round(delay / 1000)} segundos (intento ${reconnectAttempts}).`);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectToWhatsApp();
  }, delay);
}

async function connectToWhatsApp() {
  if (connectionInProgress) return;
  connectionInProgress = true;

  try {
    const baileys = await loadBaileys();
    const {
      default: makeWASocket,
      useMultiFileAuthState,
      DisconnectReason,
      fetchLatestBaileysVersion,
      makeCacheableSignalKeyStore,
      Browsers,
      proto,
    } = baileys;
    installSoundStickerSupport(proto, logger);

    const baileysLogger = pino({ level: 'silent' });
    let { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    if (!isLinked(state.creds) && !sessionReset) {
      sessionReset = true;
      fs.rmSync(AUTH_DIR, { recursive: true, force: true });
      ({ state, saveCreds } = await useMultiFileAuthState(AUTH_DIR));
    }
    if (!isLinked(state.creds) && !pairingAsked) {
      pairingAsked = true;
      pairingNumber = await askPairingNumber();
      await askOwnerNumber();
    }
    let latest = null;
    if (typeof baileys.fetchLatestWaWebVersion === 'function') {
      try { latest = await baileys.fetchLatestWaWebVersion(); } catch { latest = null; }
    }
    if (!latest?.version || latest.isLatest === false) latest = await fetchLatestBaileysVersion();
    const { version } = latest;

    // Cierra el socket anterior (si quedó vivo) para que nunca haya dos conectados con la misma sesión.
    {
      const old = activeSession.sock;
      activeSession.sock = null; // sus eventos tardíos se ignoran
      try { old?.end?.(undefined); } catch {}
    }

    const currentSock = makeWASocket({
      version,
      browser: Browsers.ubuntu('Chrome'),
      logger: baileysLogger,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, baileysLogger),
      },
      connectTimeoutMs: 60000,
      keepAliveIntervalMs: 20000,
      defaultQueryTimeoutMs: 60000,
      markOnlineOnConnect: false,
      syncFullHistory: false,
      getMessage: async () => undefined,
      cachedGroupMetadata: jid => cachedGroupMetadata(jid, currentSock),
    });
    const session = activeSession;
    installSendLimiter(currentSock, run => withConnectedSocket(session, run));
    trackSentMessages(currentSock);
    installGroupCache(currentSock);
    session.sock = currentSock;
    socketClosed = false;

    if (process.env.BOT_DEBUG_RECEIVE === '1') {
      currentSock.ws.prependOnceListener('close', code => {
        logger.info(`Cierre WebSocket de WhatsApp. Código: ${code ?? 'desconocido'}.`);
      });
    }

    currentSock.ws.on('CB:success', noteServerTime);
    currentSock.ev.on('creds.update', saveCreds);

    if (!isLinked(state.creds) && !pairingRequested) {
      if (pairingNumber) {
        pairingRequested = true;
        setTimeout(async () => {
          try {
            const code = (await currentSock.requestPairingCode(pairingNumber)).match(/.{1,4}/g).join('-');
            console.log(`\nCódigo de vinculación: ${code}`);
            console.log('En WhatsApp: Dispositivos vinculados > Vincular un dispositivo > Vincular con el número de teléfono.');
            console.log('Después de poner el código, vuelve aquí y no cierres el bot hasta que diga "Bot Conectado".');
            console.log(`Si WhatsApp dice que el código no es válido, revisa que el número +${pairingNumber} esté bien escrito.`);
            const startCmd = process.platform === 'win32' ? 'abre iniciar.bat' : 'escribe: bash start.sh';
            console.log(`Si está mal, cierra el bot con Ctrl+C y vuelve a iniciarlo para escribirlo otra vez (${startCmd}).`);
            logger.info(`CÓDIGO DE VINCULACIÓN: ${code}`);
          } catch (e) {
            pairingRequested = false;
            logger.error(`No se pudo pedir el código de vinculación: ${e.message}`);
          }
        }, 3000);
      }
    }

    currentSock.ev.on('connection.update', ({ connection, lastDisconnect, qr, receivedPendingNotifications }) => {
      if (currentSock !== activeSession.sock) return;
      if (receivedPendingNotifications === true) { syncDone = true; clearTimeout(syncFlushTimer); }
      if (qr && !pairingNumber) {
        qrcode.generate(qr, { small: true });
        try { fs.writeFileSync(QR_FILE, qr); } catch {}
        logger.info('QR nuevo listo para escanear (qr.txt).');
      }

      if (connection === 'close') {
        session.connected = false;
        socketClosed = true;
        clearTimeout(syncFlushTimer);
        if (hasBeenOnline && !closedAtServer) closedAtServer = serverNow();
        const error = lastDisconnect?.error;
        const code = error?.output?.statusCode ?? error?.data?.reason ?? error?.statusCode;
        const loggedOut = code === DisconnectReason.loggedOut;
        logger.warn(`Conexión cerrada. Código: ${code}. Detalle: ${error?.message || 'sin detalle'}.`);
        if (code === 403) logger.error('Código 403: WhatsApp suspendió este número.');
        if (loggedOut) {
          const hadConnected = wasConnected;
          activeSession = newCommandSession();
          wakeSession(session);
          if (wasConnected) {
            logger.error('WhatsApp cerró la sesión del bot. Hay que vincularlo otra vez.');
          } else {
            logger.error('La vinculación no se completó y WhatsApp cerró la sesión.');
            console.log('Suele pasar si el bot se cerró mientras WhatsApp cargaba o si falló el internet. Vamos a intentarlo otra vez.');
            console.log('Si vuelve a pasar, vincula con QR escaneándolo desde otro celular o la computadora.');
          }
          try { fs.rmSync(AUTH_DIR, { recursive: true, force: true }); } catch {}
          sessionReset = true;
          wasConnected = false;
          pairingRequested = false;
          if (!hadConnected && linkFailures < 2 && pairingAsked) {
            // Falló la vinculación: se reintenta con el mismo método y número, sin volver a preguntar.
            linkFailures++;
            logger.info(`Reintentando la vinculación (${linkFailures}/2) con el mismo método.`);
          } else {
            linkFailures = 0;
            pairingAsked = !!process.env.PAIRING_NUMBER;
            if (!pairingAsked) pairingNumber = '';
          }
          reconnectAttempts = 0;
          scheduleReconnect();
          return;
        }

        if (code === DisconnectReason.restartRequired) reconnectAttempts = 0;

        if (!isLinked(state.creds)) pairingRequested = false;
        // 515 = WhatsApp pide reabrir justo después de vincular: se hace casi de inmediato.
        scheduleReconnect(code === DisconnectReason.restartRequired ? 600 : RECONNECT_MS);
        currentSock.ev.flush();
      }

      if (connection === 'open') {
        session.oldestPendingTimestamp = baselineFor(hasBeenOnline ? closedAtServer : 0);
        hasBeenOnline = true;
        closedAtServer = 0;
        session.connected = true;
        wakeSession(session);
        wasConnected = true;
        // Seguro: si WhatsApp tarda en terminar de entregar lo acumulado, no se deja esperando a los mensajes nuevos.
        syncDone = false;
        clearTimeout(syncFlushTimer);
        syncFlushTimer = setTimeout(() => { if (!syncDone) { try { currentSock.ev.flush(); } catch {} } }, 15 * 1000);
        syncFlushTimer.unref?.();
        linkFailures = 0;
        reconnectAttempts = 0;
        if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
        try { fs.unlinkSync(QR_FILE); } catch {}
        logger.info('Bot Conectado');
        startTempCleaner();
        groupList.prefetch(currentSock);
        groupEvents.attach(currentSock);
        announceRestart(currentSock);
        if (!subbotsLoaded) { subbotsLoaded = true; setTimeout(() => subbots.loadAll(), 8000).unref?.(); }
      }
    });

    currentSock.ev.on('messages.upsert', (batch) => {
      if (currentSock !== activeSession.sock) return;
      if (process.env.BOT_DEBUG_RECEIVE === '1') {
        const pending = batch.messages.filter(m => m.messageStubType === proto.WebMessageInfo.StubType.CIPHERTEXT);
        logger.info(`Recepción ${batch.type}: ${batch.messages.length} mensajes, ${pending.length} avisos sin descifrar.`);
      }
      return handleMessagesUpsert(batch, session);
    });
  } catch (error) {
    logger.error(`No se pudo iniciar la conexión: ${error?.stack || error}`);
    socketClosed = true;
    scheduleReconnect();
  } finally {
    connectionInProgress = false;
  }
}

// Vigilante: si por cualquier razón no hay conexión ni reintento programado, reconecta.
setInterval(() => {
  if (socketClosed && !activeSession.connected && !connectionInProgress && !reconnectTimer) {
    logger.warn('Sin conexión y sin reintento pendiente: reconectando.');
    scheduleReconnect();
  }
}, 15 * 1000).unref();

process.on('unhandledRejection', (r) => logger.error(`Unhandled Rejection: ${r?.stack || r}`));
process.on('uncaughtException', (e) => logger.error(`Uncaught Exception: ${e?.stack || e}`));

subbots.init({
  loadBaileys, pino, logger, handleMessagesUpsert, newCommandSession, wakeSession, installSendLimiter,
  trackSentMessages, installGroupCache, cachedGroupMetadata, withConnectedSocket, serverNow, baselineFor, noteServerTime,
  isLinked, installSoundStickerSupport,
});

connectToWhatsApp();
