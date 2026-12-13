const COMMAND_GAP_MS  = 1 * 1000;
const HEAVY_GAP_MS    = 5 * 1000;
const USER_WINDOW_MS  = 10 * 1000;
const USER_MAX        = 10;
const HEAVY_WINDOW_MS = 60 * 1000;
const HEAVY_MAX       = 6;
const GROUP_WINDOW_MS = 10 * 1000;
const GROUP_MAX       = 25;
const STICKER_WINDOW_MS = 60 * 60 * 1000;
const STICKER_MAX       = 15;
const NOTICE_GAP_MS     = 30 * 1000;

const HEAVY_COMMANDS = new Set(['#s+a', '#tomp4', '#stickertovideo', '#s2mp4', '#recortar', '#1:1', '#1x1', '#square',
  '#play', '#musica', '#ytmp3', '#video', '#ytmp4', '#dl', '#tiktok', '#tt', '#fb', '#facebook', '#ig', '#instagram', '#twitter', '#x', '#pinterest',
  '#clima', '#traducir', '#tr', '#wiki', '#acortar', '#ia', '#ai', '#qr', '#rstikers', '#rstickers', '#recopilar', '#mp3', '#album', '#playlist', '#podcast', '#subbot', '#serbot', '#rendimiento', '#estado', '#status', '#ping', '#imagen', '#img', '#imagenes', '#tts', '#voz', '#tomp3', '#toptt', '#tovoz']);

const STICKER_COMMANDS = new Set(['#s', '#sticker', '#stiker', '#s+a']);

const windows = {
  user:    { ms: USER_WINDOW_MS,    max: USER_MAX,    hits: new Map() },
  heavy:   { ms: HEAVY_WINDOW_MS,   max: HEAVY_MAX,   hits: new Map() },
  group:   { ms: GROUP_WINDOW_MS,   max: GROUP_MAX,   hits: new Map() },
  sticker: { ms: STICKER_WINDOW_MS, max: STICKER_MAX, hits: new Map() },
};
const gaps = {
  cooldown:      { ms: COMMAND_GAP_MS, last: new Map() },
  heavyCooldown: { ms: HEAVY_GAP_MS,   last: new Map() },
};
const lastNotice = new Map();

function recent(win, id, now) {
  const list = win.hits.get(id);
  if (!list) return [];
  while (list.length && now - list[0] >= win.ms) list.shift();
  if (!list.length) win.hits.delete(id);
  return list;
}

setInterval(() => {
  const now = Date.now();
  for (const win of Object.values(windows))
    for (const id of [...win.hits.keys()]) recent(win, id, now);
  for (const gap of Object.values(gaps))
    for (const [id, at] of gap.last)
      if (now - at >= gap.ms) gap.last.delete(id);
  for (const [id, at] of lastNotice)
    if (now - at >= NOTICE_GAP_MS) lastNotice.delete(id);
}, 60 * 1000).unref();

function shouldNotify(id, now) {
  const at = lastNotice.get(id);
  if (at && now - at < NOTICE_GAP_MS) return false;
  lastNotice.set(id, now);
  return true;
}

function limited(reason, remainingMs, noticeId, now) {
  const remaining = Math.max(1, Math.ceil(remainingMs / 1000));
  const notify = reason !== 'cooldown' && shouldNotify(noticeId, now);
  return { limited: true, reason, remaining, notify };
}

function checkRateLimit(userId, { chatId, isGroup = false, heavy = false, sticker = false, exempt = false, full = true } = {}) {
  if (exempt) return { limited: false };
  const now = Date.now();

  if (full) {
    const active = heavy ? ['cooldown', 'heavyCooldown'] : ['cooldown'];
    for (const reason of active) {
      const at = gaps[reason].last.get(userId);
      if (at && now - at < gaps[reason].ms) return limited(reason, at + gaps[reason].ms - now, userId, now);
    }
  }

  const checks = [];
  if (full && isGroup && chatId) checks.push(['group', chatId]);
  checks.push(['user', userId]);
  if (full && heavy) checks.push(['heavy', userId]);
  if (full && sticker) checks.push(['sticker', userId]);

  for (const [reason, id] of checks) {
    const win = windows[reason];
    const list = recent(win, id, now);
    if (list.length >= win.max) {
      const noticeId = reason === 'group' ? `group:${id}` : userId;
      return limited(reason, list[0] + win.ms - now, noticeId, now);
    }
  }

  for (const [reason, id] of checks) {
    const win = windows[reason];
    if (!win.hits.has(id)) win.hits.set(id, []);
    win.hits.get(id).push(now);
  }
  if (full) {
    gaps.cooldown.last.set(userId, now);
    if (heavy) gaps.heavyCooldown.last.set(userId, now);
  }
  return { limited: false };
}

function rateLimitMessage({ reason, remaining }) {
  if (reason === 'sticker') return `Llegaste al límite de ${STICKER_MAX} stickers por hora. Podrás hacer más en ${Math.ceil(remaining / 60)} min.`;
  if (reason === 'group') return `El bot está recibiendo muchos comandos en este grupo. Esperen ${remaining}s.`;
  if (reason === 'heavy') return `Solo puedes usar ${HEAVY_MAX} conversiones por minuto. Espera ${remaining}s.`;
  if (reason === 'heavyCooldown') return `Espera ${remaining}s antes de otra conversión.`;
  if (reason === 'cooldown') return `Espera ${remaining}s entre comandos.`;
  return `Vas muy rápido. Espera ${remaining}s.`;
}

module.exports = { checkRateLimit, rateLimitMessage, HEAVY_COMMANDS, STICKER_COMMANDS };
