'use strict';

// Recopilación de stickers por grupo (#rstikers).
// Guarda cada sticker (con o sin audio) una sola vez en stickerpacks/<grupo>/ y los reparte en
// paquetes de 60: del 1.º al 60.º es el paquete 1, del 61.º al 120.º el paquete 2, y así.

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const logger = require('./logger');
const { downloadContentFromMessage } = require('./baileys');
const { unwrapMessage } = require('./common');
const { createLimiter } = require('./extra');

const ROOT = path.join(__dirname, '..', 'stickerpacks');
const PACK_SIZE = 60;
const MAX_PER_GROUP = Number(process.env.MAX_STICKERS_PER_GROUP) || 3000;
const DOWNLOAD_TIMEOUT = 60 * 1000;
const limit = createLimiter(2);
const SEEN_MAX = Number(process.env.RSTIKERS_SEEN_MAX) || 1500;       // stickers vistos que se recuerdan por grupo
const SEEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;                           // WhatsApp borra los archivos viejos de sus servidores
const PASSIVE = process.env.RSTIKERS_PASSIVE !== '0';                   // anotar siempre los stickers que se ven (solo datos, sin archivos)
const seenCache = new Map();                                            // jid -> { entries: { sha: {...} } }
const seenTimers = new Map();
const reserved = new Map(); // jid -> huellas que se están guardando ahora mismo (evita guardar dos veces lo mismo a la vez)

const groups = new Map(); // jid -> { jid, name, collecting, items: [...] }
const saveTimers = new Map();

const dirOf = (jid) => path.join(ROOT, jid.replace(/[^a-z0-9-]/gi, '_'));

function load() {
  let dirs = [];
  try { dirs = fs.readdirSync(ROOT, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return; }
  for (const d of dirs) {
    try {
      const g = JSON.parse(fs.readFileSync(path.join(ROOT, d, 'index.json'), 'utf8'));
      if (g?.jid && Array.isArray(g.items)) groups.set(g.jid, g);
    } catch {}
  }
}
load();

function saveNow(jid) {
  clearTimeout(saveTimers.get(jid));
  saveTimers.delete(jid);
  const g = groups.get(jid);
  if (!g) return;
  try {
    fs.mkdirSync(dirOf(jid), { recursive: true });
    fs.writeFileSync(path.join(dirOf(jid), 'index.json.tmp'), JSON.stringify(g));
    fs.renameSync(path.join(dirOf(jid), 'index.json.tmp'), path.join(dirOf(jid), 'index.json'));
  } catch (e) { logger.warn(`stickerStore: no pude guardar el índice: ${e.message}`); }
}

function saveSoon(jid) {
  if (saveTimers.has(jid)) return;
  const t = setTimeout(() => saveNow(jid), 2000);
  t.unref?.();
  saveTimers.set(jid, t);
}
process.on('exit', () => { for (const jid of [...saveTimers.keys()]) saveNow(jid); });

// ---- Comparar stickers por su CONTENIDO (no por el nombre del archivo ni por sus metadatos) ----
// Dos stickers que solo cambian en el nombre del paquete / autor (EXIF) son la misma imagen: se guarda uno.
function contentHash(buf) {
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') {
    return crypto.createHash('sha1').update(buf).digest('hex');
  }
  const h = crypto.createHash('sha1');
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const data = buf.subarray(off + 8, off + 8 + size);
    if (id !== 'VP8X' && id !== 'EXIF' && id !== 'XMP ' && id !== 'ICCP') { h.update(id); h.update(data); }
    off += 8 + size + (size & 1);
  }
  return h.digest('hex');
}

const sha1 = (buf) => crypto.createHash('sha1').update(buf).digest('hex');
const keyOf = (webpHash, audioHash) => (audioHash ? `${webpHash}:${audioHash}` : webpHash);

/** Calcula la "huella" de los stickers guardados antes de esta versión (se hace una sola vez). */
async function ensureKeys(g) {
  const dir = dirOf(g.jid);
  let changed = false;
  for (const item of g.items) {
    if (item.key) continue;
    try {
      const webp = await fsp.readFile(path.join(dir, item.file));
      const audio = item.audio ? await fsp.readFile(path.join(dir, item.audio)).catch(() => null) : null;
      item.key = keyOf(contentHash(webp), audio ? sha1(audio) : '');
      changed = true;
    } catch { item.key = `file:${item.sha}`; }
  }
  if (changed) saveSoon(g.jid);
}

// ---- Stickers vistos (solo datos para poder bajarlos después, no se guarda ningún archivo) ----
function seenFile(jid) { return path.join(dirOf(jid), 'seen.json'); }

function loadSeen(jid) {
  let s = seenCache.get(jid);
  if (s) return s;
  s = { entries: {} };
  try { s.entries = JSON.parse(fs.readFileSync(seenFile(jid), 'utf8')).entries || {}; } catch {}
  seenCache.set(jid, s);
  return s;
}

function saveSeenNow(jid) {
  clearTimeout(seenTimers.get(jid));
  seenTimers.delete(jid);
  const s = seenCache.get(jid);
  if (!s) return;
  try {
    fs.mkdirSync(dirOf(jid), { recursive: true });
    fs.writeFileSync(`${seenFile(jid)}.tmp`, JSON.stringify(s));
    fs.renameSync(`${seenFile(jid)}.tmp`, seenFile(jid));
  } catch (e) { logger.warn(`stickerStore: no pude guardar los stickers vistos: ${e.message}`); }
}

function saveSeenSoon(jid) {
  if (seenTimers.has(jid)) return;
  const t = setTimeout(() => saveSeenNow(jid), 5000);
  t.unref?.();
  seenTimers.set(jid, t);
}
process.on('exit', () => { for (const jid of [...seenTimers.keys()]) saveSeenNow(jid); });

const b64 = (v) => (v?.length ? Buffer.from(v).toString('base64') : undefined);

/** Anota que se vio un sticker en el grupo (con lo necesario para bajarlo más tarde). */
function note(message) {
  if (!PASSIVE) return;
  const jid = message?.key?.remoteJid;
  if (!jid?.endsWith('@g.us')) return;
  const st = unwrapMessage(message.message)?.stickerMessage;
  if (!st?.mediaKey || !(st.directPath || st.url)) return;
  const sha = seenKey(st);
  if (!sha) return;
  const s = loadSeen(jid);
  if (s.entries[sha]) return;
  const entry = { k: b64(st.mediaKey), p: st.directPath, u: st.url, l: Number(st.fileLength) || undefined, a: st.isAnimated ? 1 : 0, t: Date.now() };
  const au = st.audioMessage;
  if (au?.mediaKey && (au.directPath || au.url)) {
    entry.au = { k: b64(au.mediaKey), p: au.directPath, u: au.url, s: Number(au.seconds) || undefined, w: b64(au.waveform) };
  }
  s.entries[sha] = entry;
  const keys = Object.keys(s.entries);
  if (keys.length > SEEN_MAX) for (const k of keys.sort((x, y) => s.entries[x].t - s.entries[y].t).slice(0, keys.length - SEEN_MAX)) delete s.entries[k];
  saveSeenSoon(jid);
}

/**
 * Baja y guarda los stickers que el bot ya había visto en el grupo y todavía no están guardados.
 * @returns {Promise<{ tried: number, saved: number, dup: number, failed: number }>}
 */
async function ingestSeen(jid) {
  const g = groups.get(jid);
  const result = { tried: 0, saved: 0, dup: 0, failed: 0 };
  if (!g) return result;
  const s = loadSeen(jid);
  const known = new Set(g.items.map((i) => i.sid || i.sha));
  const now = Date.now();
  const todo = Object.entries(s.entries).filter(([sha, e]) => !known.has(sha) && !e.done && (e.f || 0) < 2 && now - e.t < SEEN_TTL_MS);
  await Promise.all(todo.map(([sha, e]) => limit(async () => {
    result.tried++;
    const st = {
      fileSha256: Buffer.from(sha.split(':')[0], 'hex'), mediaKey: Buffer.from(e.k, 'base64'), directPath: e.p, url: e.u, fileLength: e.l, isAnimated: !!e.a,
      ...(e.au ? { audioMessage: { mediaKey: Buffer.from(e.au.k, 'base64'), directPath: e.au.p, url: e.au.u, seconds: e.au.s, waveform: e.au.w ? Buffer.from(e.au.w, 'base64') : undefined } } : {}),
    };
    const r = await save(jid, st);
    if (r === 'new') { result.saved++; e.done = true; } else if (r === 'dup') { result.dup++; e.done = true; } else { result.failed++; e.f = (e.f || 0) + 1; }
  })));
  saveSeenNow(jid);
  return result;
}

const seenPending = (jid) => {
  const g = groups.get(jid);
  const known = new Set((g?.items || []).map((i) => i.sid || i.sha));
  return Object.entries(loadSeen(jid).entries).filter(([sha, e]) => !known.has(sha) && !e.done && (e.f || 0) < 2).length;
};

const get = (jid) => groups.get(jid) || null;
const isCollecting = (jid) => !!groups.get(jid)?.collecting;

function enable(jid, name) {
  const g = groups.get(jid) || { jid, name: name || jid, collecting: true, items: [] };
  g.collecting = true;
  if (name) g.name = name;
  groups.set(jid, g);
  saveNow(jid);
  return g;
}

function disable(jid) {
  const g = groups.get(jid);
  if (g) { g.collecting = false; saveNow(jid); }
}

function wipe(jid) {
  groups.delete(jid);
  seenCache.delete(jid);
  try { fs.rmSync(dirOf(jid), { recursive: true, force: true }); } catch {}
}

async function download(content, type) {
  const stream = await downloadContentFromMessage(content, type);
  let timer;
  const timeout = new Promise((_, rej) => { timer = setTimeout(() => { stream.destroy?.(); rej(new Error('download timeout')); }, DOWNLOAD_TIMEOUT); });
  const read = (async () => {
    const chunks = [];
    for await (const c of stream) chunks.push(c);
    return Buffer.concat(chunks);
  })();
  read.catch(() => {});
  try { return await Promise.race([read, timeout]); } finally { clearTimeout(timer); }
}

/** Identidad de un sticker visto: su archivo y, si lo tiene, su audio (un sticker con audio no es el mismo que sin audio). */
function seenKey(st) {
  const sha = shaOf(st);
  if (!sha) return null;
  const a = st.audioMessage?.mediaKey;
  return a?.length ? `${sha}:${Buffer.from(a).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, 10)}` : sha;
}

function shaOf(st) {
  const f = st.fileSha256;
  if (!f) return null;
  if (typeof f === 'string') return Buffer.from(f, 'base64').toString('hex');
  return Buffer.from(f).toString('hex');
}

/**
 * Guarda el sticker de un mensaje si el grupo está en recopilación (o con force).
 * @returns {Promise<'new'|'dup'|'skip'|'full'|'error'>}
 */
function collect(message, sock, { force = false } = {}) {
  const jid = message?.key?.remoteJid;
  if (!jid?.endsWith('@g.us')) return Promise.resolve('skip');
  const st = unwrapMessage(message.message)?.stickerMessage;
  if (!st) return Promise.resolve('skip');
  if (!force && !isCollecting(jid)) { note(message); return Promise.resolve('skip'); }
  note(message); // si algo falla al bajarlo, queda anotado para reintentar con #rstikers
  return limit(async () => {
    const r = await save(jid, st);
    if (r === 'new' || r === 'dup') { const e = loadSeen(jid).entries[seenKey(st)]; if (e) e.done = true; }
    return r;
  });
}

async function save(jid, st) {
  const g = groups.get(jid);
  if (!g) return 'skip';
  if (g.items.length >= MAX_PER_GROUP) return 'full';
  try {
    let sha = shaOf(st);
    const sid = seenKey(st);
    if (sid && g.items.some((i) => (i.sid || i.sha) === sid)) return 'dup';
    const webp = await download(st, 'sticker');
    if (!webp?.length) return 'error';
    if (!sha) sha = crypto.createHash('sha1').update(webp).digest('hex');

    let audioBuf = null;
    if (st.audioMessage) {
      try { audioBuf = await download(st.audioMessage, 'audio'); } catch (e) { logger.warn(`stickerStore: no pude bajar el audio de un sticker: ${e.message}`); }
    }
    // Misma imagen (aunque cambie el nombre del paquete, el autor o el archivo) = repetido
    await ensureKeys(g);
    const key = keyOf(contentHash(webp), audioBuf?.length ? sha1(audioBuf) : '');
    const inFlight = reserved.get(jid) || reserved.set(jid, new Set()).get(jid);
    if (g.items.some((i) => i.key === key) || inFlight.has(key)) return 'dup';
    inFlight.add(key);
    try {

    const base = `${sha.slice(0, 12)}${crypto.createHash('sha1').update(key).digest('hex').slice(0, 8)}`;
    const dir = dirOf(jid);
    await fsp.mkdir(dir, { recursive: true });
    const item = { sha, sid: sid || sha, key, file: `${base}.webp`, animated: !!st.isAnimated, ts: Date.now() };
    await fsp.writeFile(path.join(dir, item.file), webp);
    if (audioBuf?.length) {
      item.audio = `${base}.ogg`;
      item.seconds = Number(st.audioMessage.seconds) || undefined;
      if (st.audioMessage.waveform?.length) item.waveform = Buffer.from(st.audioMessage.waveform).toString('base64');
      await fsp.writeFile(path.join(dir, item.audio), audioBuf);
    }
    g.items.push(item);
    saveSoon(jid);
    return 'new';
    } finally {
      inFlight.delete(key);
    }
  } catch (e) {
    logger.warn(`stickerStore: no pude guardar un sticker: ${e.message}`);
    return 'error';
  }
}

function summary(jid) {
  const g = groups.get(jid);
  const items = g?.items || [];
  const packs = [];
  for (let i = 0; i < items.length; i += PACK_SIZE) {
    const slice = items.slice(i, i + PACK_SIZE);
    packs.push({ n: packs.length + 1, count: slice.length, withAudio: slice.filter((x) => x.audio).length });
  }
  return { total: items.length, withAudio: items.filter((x) => x.audio).length, packs, collecting: !!g?.collecting, name: g?.name || '' };
}

const packItems = (jid, n) => (groups.get(jid)?.items || []).slice((n - 1) * PACK_SIZE, n * PACK_SIZE);

async function readItem(jid, item) {
  const dir = dirOf(jid);
  return {
    sticker: await fsp.readFile(path.join(dir, item.file)),
    audio: item.audio ? await fsp.readFile(path.join(dir, item.audio)).catch(() => null) : null,
    seconds: item.seconds,
    waveform: item.waveform ? Buffer.from(item.waveform, 'base64') : undefined,
  };
}

// ---- ZIP sin compresión (los .webp ya vienen comprimidos) ----
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function makeZip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const crc = crc32(e.data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(0, 8);
    lh.writeUInt16LE(0, 10); lh.writeUInt16LE(0x0021, 12); lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(e.data.length, 18); lh.writeUInt32LE(e.data.length, 22); lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    parts.push(lh, name, e.data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(0, 10);
    ch.writeUInt16LE(0, 12); ch.writeUInt16LE(0x0021, 14); ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(e.data.length, 20); ch.writeUInt32LE(e.data.length, 24); ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    offset += 30 + name.length + e.data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

/** ZIP del paquete n: los .webp, los audios de los stickers con sonido y un pack.json. */
async function buildZip(jid, n) {
  const g = groups.get(jid);
  const items = packItems(jid, n);
  if (!g || !items.length) return null;
  const entries = [];
  const meta = [];
  let i = 0;
  for (const item of items) {
    i++;
    const num = String(i).padStart(2, '0');
    const dir = dirOf(jid);
    entries.push({ name: `${num}.webp`, data: await fsp.readFile(path.join(dir, item.file)) });
    if (item.audio) {
      const a = await fsp.readFile(path.join(dir, item.audio)).catch(() => null);
      if (a) entries.push({ name: `${num}.ogg`, data: a });
    }
    meta.push({ file: `${num}.webp`, audio: item.audio ? `${num}.ogg` : null, animated: item.animated });
  }
  entries.push({ name: 'pack.json', data: Buffer.from(JSON.stringify({ name: `${g.name} ${n}`, group: g.name, pack: n, stickers: meta }, null, 2)) });
  return makeZip(entries);
}

module.exports = {
  PACK_SIZE, MAX_PER_GROUP, get, isCollecting, note, ingestSeen, seenPending, contentHash, enable, disable, wipe, collect, summary, packItems, readItem, buildZip, makeZip, crc32,
};
