'use strict';

// Subbots: otras personas vinculan su propio WhatsApp (por QR o código) y ese número también
// responde a los comandos. Cada subbot tiene su sesión en subbots/<id>/ y se reconecta solo.
// Corren DENTRO de este mismo programa: si el equipo donde corre el bot se apaga, también se apagan.

const fs = require('fs');
const path = require('path');
const logger = require('./logger');
const { getSetting } = require('../config/settings');
const groupList = require('./groupList');

const SUB_DIR = path.join(__dirname, '..', 'subbots');
const LINK_TIMEOUT_MS = 3 * 60 * 1000;
const RECONNECT_MS = 5000;
const DEFAULT_MAX = 5;

let ctx = null;
const subs = new Map();
let versionCache = null;

const digits = (j) => String(j || '').split('@')[0].split(':')[0].replace(/\D/g, '');
const dirOf = (key) => path.join(SUB_DIR, key);
const maxSubs = () => Math.max(1, Number(getSetting('maxSubbots')) || DEFAULT_MAX);

function init(context) { ctx = context; }

async function getVersion(b) {
  if (versionCache && Date.now() - versionCache.ts < 30 * 60 * 1000) return versionCache.version;
  let latest = null;
  if (typeof b.fetchLatestWaWebVersion === 'function') {
    try { latest = await b.fetchLatestWaWebVersion(); } catch { latest = null; }
  }
  if (!latest?.version || latest.isLatest === false) latest = await b.fetchLatestBaileysVersion();
  versionCache = { version: latest.version, ts: Date.now() };
  return latest.version;
}

const info = (s) => ({ key: s.key, number: s.number, status: s.status, linked: !!s.linked, since: s.onlineSince || null });
const list = () => [...subs.values()].map(info);
const get = (key) => subs.get(key);
const find = (q) => {
  const d = digits(q);
  return d ? [...subs.values()].find((s) => s.key === d || s.number === d) : null;
};

function readLinked(key) {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(dirOf(key), 'creds.json'), 'utf8'));
    return !!(c.registered || c.account);
  } catch { return false; }
}

async function destroy(key, { logout = false } = {}) {
  const sub = subs.get(key);
  if (!sub) return false;
  sub.alive = false;
  clearTimeout(sub.linkTimer);
  clearTimeout(sub.retryTimer);
  subs.delete(key);
  if (sub.session) { sub.session.alive = false; ctx.wakeSession(sub.session); }
  try { if (logout && sub.sock && sub.session?.connected) await sub.sock.logout(); } catch {}
  try { sub.sock?.end?.(undefined); } catch {}
  try { sub.sock?.ws?.close(); } catch {}
  try { fs.rmSync(dirOf(key), { recursive: true, force: true }); } catch {}
  return true;
}

function scheduleRetry(sub, delay) {
  if (!sub.alive || sub.retryTimer) return;
  sub.retryTimer = setTimeout(() => { sub.retryTimer = null; connect(sub); }, delay);
}

async function connect(sub) {
  if (!sub.alive || sub.connecting) return;
  sub.connecting = true;
  try {
    const b = await ctx.loadBaileys();
    const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, makeCacheableSignalKeyStore, Browsers, proto } = b;
    ctx.installSoundStickerSupport(proto, logger);
    const baileysLogger = ctx.pino({ level: 'silent' });
    const { state, saveCreds } = await useMultiFileAuthState(dirOf(sub.key));
    const version = await getVersion(b);

    if (sub.session) { sub.session.alive = false; ctx.wakeSession(sub.session); }
    if (sub.sock) { const old = sub.sock; sub.sock = null; try { old.end?.(undefined); } catch {} }
    const session = ctx.newCommandSession(ctx.baselineFor(sub.closedAt)); // no procesa lo enviado con el bot apagado
    session.sub = true;
    session.alive = true;

    const sock = makeWASocket({
      version,
      browser: Browsers.ubuntu('Chrome'),
      logger: baileysLogger,
      auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, baileysLogger) },
      connectTimeoutMs: 60000,
      keepAliveIntervalMs: 20000,
      defaultQueryTimeoutMs: 60000,
      markOnlineOnConnect: false,
      syncFullHistory: false,
      getMessage: async () => undefined,
      cachedGroupMetadata: (jid) => ctx.cachedGroupMetadata(jid, sock),
    });
    session.sock = sock;
    sub.session = session;
    sub.sock = sock;
    ctx.installSendLimiter(sock, (run) => ctx.withConnectedSocket(session, run));
    ctx.trackSentMessages(sock);
    ctx.installGroupCache(sock);
    sock.ws.on('CB:success', ctx.noteServerTime);
    sock.ev.on('creds.update', saveCreds);

    if (!ctx.isLinked(state.creds) && sub.mode === 'code' && sub.number && !sub.codeSent) {
      sub.codeSent = true;
      setTimeout(async () => {
        if (!sub.alive || sub.sock !== sock) return;
        try {
          const code = (await sock.requestPairingCode(sub.number)).match(/.{1,4}/g).join('-');
          sub.hooks.onCode?.(code);
        } catch (e) {
          logger.error(`[subbot ${sub.key}] no pude pedir el código: ${e.message}`);
          sub.hooks.onError?.('No pude generar el código. Revisa que el número esté bien escrito (con código de país) y vuelve a intentar.');
          destroy(sub.key);
        }
      }, 3000);
    }

    sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
      if (!sub.alive || sub.sock !== sock) return;
      if (qr && sub.mode === 'qr' && !sub.linked && sub.qrSent < 5) {
        sub.qrSent++;
        sub.hooks.onQr?.(qr, sub.qrSent);
      }
      if (connection === 'open') {
        sub.closedAt = 0;
        session.connected = true;
        ctx.wakeSession(session);
        sub.status = 'online';
        sub.linked = true;
        sub.onlineSince = Date.now();
        clearTimeout(sub.linkTimer);
        sub.number = digits(sock.user?.id) || sub.number;
        try { fs.writeFileSync(path.join(dirOf(sub.key), 'meta.json'), JSON.stringify({ number: sub.number, since: Date.now() })); } catch {}
        logger.info(`[subbot ${sub.number || sub.key}] conectado`);
        groupList.prefetch(sock);
        require('./groupEvents').attach(sock);
        if (!sub.announced) { sub.announced = true; sub.hooks.onLinked?.(info(sub)); }
      }
      if (connection === 'close') {
        session.connected = false;
        if (sub.linked && !sub.closedAt) sub.closedAt = ctx.serverNow();
        sub.status = 'offline';
        const error = lastDisconnect?.error;
        const code = error?.output?.statusCode ?? error?.data?.reason ?? error?.statusCode;
        logger.warn(`[subbot ${sub.number || sub.key}] conexión cerrada (${code}).`);
        if (code === DisconnectReason.loggedOut) {
          logger.warn(`[subbot ${sub.number || sub.key}] cerró la sesión desde el celular; lo elimino.`);
          sub.hooks.onLoggedOut?.();
          destroy(sub.key);
          return;
        }
        scheduleRetry(sub, code === DisconnectReason.restartRequired ? 1000 : RECONNECT_MS);
      }
    });
    sock.ev.on('messages.upsert', (batch) => ctx.handleMessagesUpsert(batch, session));
  } catch (e) {
    logger.error(`[subbot ${sub.key}] no pude iniciar: ${e?.stack || e}`);
    scheduleRetry(sub, RECONNECT_MS);
  } finally {
    sub.connecting = false;
  }
}

/** Crea un subbot nuevo. mode: 'qr' | 'code' (con number). hooks: onQr, onCode, onLinked, onTimeout, onError. */
function start({ key, mode, number = '', hooks = {} }) {
  if (subs.has(key)) throw Object.assign(new Error('exists'), { code: 'exists' });
  if (subs.size >= maxSubs()) throw Object.assign(new Error('full'), { code: 'full' });
  fs.rmSync(dirOf(key), { recursive: true, force: true });
  fs.mkdirSync(dirOf(key), { recursive: true });
  const sub = { key, mode, number, hooks, alive: true, status: 'starting', qrSent: 0, linked: false };
  subs.set(key, sub);
  sub.linkTimer = setTimeout(() => {
    if (!sub.linked && sub.alive) { hooks.onTimeout?.(); destroy(key); }
  }, LINK_TIMEOUT_MS);
  connect(sub);
  return info(sub);
}

/** Al arrancar: vuelve a conectar los subbots que ya estaban vinculados. */
function loadAll() {
  let dirs = [];
  try { dirs = fs.readdirSync(SUB_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return; }
  let delay = 0;
  for (const key of dirs) {
    if (!readLinked(key)) { fs.rmSync(dirOf(key), { recursive: true, force: true }); continue; }
    let number = '';
    try { number = JSON.parse(fs.readFileSync(path.join(dirOf(key), 'meta.json'), 'utf8')).number || ''; } catch {}
    const sub = { key, mode: null, number, hooks: {}, alive: true, status: 'starting', qrSent: 0, linked: true, announced: true };
    subs.set(key, sub);
    setTimeout(() => connect(sub), delay);
    delay += 3000;
  }
  if (subs.size) logger.info(`Reconectando ${subs.size} subbot(s).`);
}

module.exports = { init, start, destroy, list, get, find, loadAll, maxSubs, digits };
