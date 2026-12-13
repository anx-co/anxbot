'use strict';

// Descargas con yt-dlp:
//   #play <búsqueda o link>   → audio (mp3)        (#musica, #ytmp3)
//   #video <búsqueda o link>  → video (mp4)        (#ytmp4)
//   #mp3 <link>               → una canción a MP3 (#album #playlist #podcast)
//   #mp3 <link> all           → álbum, playlist o podcast completo en MP3 (máx. 30; "all 50" para más)
//   #dl <link>                → video o imagen de TikTok, Instagram, Facebook, X, Pinterest, YouTube...
//                               (#tiktok #tt #ig #instagram #fb #facebook #twitter #x #pinterest)

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { execFile } = require('child_process');
const logger = require('../utils/logger');
const { sendReaction, filepathTemp } = require('../utils/common');
const { ytDlpPath, ffmpegLocationArgs, findLink, missingToolMsg, downloadLink } = require('../utils/linkMedia');
const { argsOf, commandOf, createLimiter, sleep, digits } = require('../utils/extra');
const collections = require('../utils/collections');

const AUDIO = new Set(['#play', '#musica', '#ytmp3']);
const VIDEO = new Set(['#video', '#ytmp4']);
const COLLECTION = new Set(['#mp3', '#album', '#playlist', '#podcast']);
const LINKS = new Set(['#dl', '#tiktok', '#tt', '#fb', '#facebook', '#ig', '#instagram', '#twitter', '#x', '#pinterest']);

const MAX_AUDIO_MB = 50;
const MAX_VIDEO_MB = 60;
const MAX_AUDIO_SECONDS = 20 * 60;
const MAX_VIDEO_SECONDS = 15 * 60;
const TIMEOUT_MS = 5 * 60 * 1000;
const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif']);
const DEFAULT_TRACKS = Number(process.env.MAX_TRACKS) || 30;
const HARD_MAX_TRACKS = 60;
const MAX_PODCAST_SECONDS = 90 * 60;
const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';
const COOKIES = path.join(__dirname, '..', 'config', 'cookies.txt');

const limit = createLimiter(2);

function runYtDlp(args) {
  return new Promise((resolve, reject) => {
    execFile(ytDlpPath(), args, { timeout: TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) { err.stderr = String(stderr || ''); err.stdout = String(stdout || ''); return reject(err); }
      resolve(String(stdout || ''));
    });
  });
}

function friendlyError(err) {
  const msg = String(err.stderr || err.message || '').toLowerCase();
  if (err.code === 'ENOENT') return 'Falta instalar yt-dlp en el servidor del bot.';
  if (err.killed) return 'La descarga tardó demasiado. Prueba con algo más corto.';
  if (msg.includes('sign in to confirm') || msg.includes('not a bot')) return 'YouTube pidió verificación. El dueño puede poner un archivo config/cookies.txt para arreglarlo.';
  if (msg.includes('http error 403') || msg.includes('http error 429')) return 'El sitio bloqueó la descarga. Si es YouTube, el dueño debe actualizar yt-dlp (pip install -U yt-dlp).';
  if (msg.includes('private') || msg.includes('login')) return 'Ese contenido es privado o pide iniciar sesión.';
  if (msg.includes('unsupported url')) return 'No reconozco ese link.';
  if (msg.includes('video unavailable') || msg.includes('not available')) return 'Ese video no está disponible.';
  return 'No pude descargarlo. Revisa el link y prueba otra vez.';
}

/** Descarga con yt-dlp y devuelve { file, title }. */
async function fetchWithYtDlp(input, mode, opts = {}) {
  const base = filepathTemp('dl', '');
  const isUrl = /^https?:\/\//i.test(input);
  const target = isUrl ? input : `ytsearch1:${input}`;
  const common = [
    '--no-playlist', '--no-warnings', '--no-progress', '--no-mtime',
    ...ffmpegLocationArgs(),
    ...(fs.existsSync(COOKIES) ? ['--cookies', COOKIES] : []),
    '-o', `${base}.%(ext)s`,
    '--print', '%(title)s', '--print', 'after_move:filepath', '--no-simulate',
  ];
  let args;
  if (mode === 'audio') {
    args = [
      ...common, '-f', 'bestaudio/best', '-x', '--audio-format', 'mp3', '--audio-quality', String(opts.quality ?? 5),
      '--max-filesize', `${MAX_AUDIO_MB}M`, '--match-filters', `!is_live & duration <=? ${opts.maxSeconds || MAX_AUDIO_SECONDS}`,
    ];
  } else {
    args = [
      ...common, '-f', 'bv*[height<=720]+ba/b[height<=720]/b', '-S', 'vcodec:h264,res,acodec:aac',
      '--merge-output-format', 'mp4', '--max-filesize', `${MAX_VIDEO_MB}M`,
      '--match-filters', `!is_live & duration <=? ${MAX_VIDEO_SECONDS}`,
    ];
  }
  let keep = null;
  try {
    const out = await runYtDlp([...args, '--', target]);
    const lines = out.trim().split('\n').map((l) => l.trim()).filter(Boolean);
    const file = lines[lines.length - 1];
    if (!file || !fs.existsSync(file)) {
      throw Object.assign(new Error('sin archivo'), { userMsg: `No se pudo bajar: es muy largo, es una transmisión en vivo o pesa más de ${mode === 'audio' ? MAX_AUDIO_MB : MAX_VIDEO_MB} MB.` });
    }
    keep = file;
    return { file, title: lines.length > 1 ? lines[0] : 'archivo' };
  } finally {
    const dir = path.dirname(base);
    const prefix = `${path.basename(base)}.`;
    const names = await fsp.readdir(dir).catch(() => []);
    // Deja solo el archivo final; borra restos (.part, .webm sin convertir...)
    await Promise.all(names.filter((n) => n.startsWith(prefix) && path.join(dir, n) !== keep).map((n) => fsp.unlink(path.join(dir, n)).catch(() => {})));
  }
}

const safeName = (t) => String(t).replace(/[\\/:*?"<>|\n\r]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'archivo';


// ---------- Álbumes, playlists y podcasts ----------
const rand = (a, b) => a + Math.random() * (b - a);
const busyUsers = new Set();
const COLLECTION_USAGE = '*#mp3 <link>* — una canción a MP3\n*#mp3 <link> all* — álbum, playlist o podcast completo (máx. ' + DEFAULT_TRACKS + '; "all 50" para más, hasta ' + HARD_MAX_TRACKS + ')\nFunciona con YouTube, YouTube Music, SoundCloud, Bandcamp y Spotify (Spotify se busca en YouTube).';

async function sendTrack(sock, chat, quoted, source, displayName, podcast) {
  const res = await limit(() => fetchWithYtDlp(source, 'audio', podcast ? { maxSeconds: MAX_PODCAST_SECONDS, quality: 9 } : {}));
  try {
    await sock.sendMessage(chat, { audio: { url: res.file }, mimetype: 'audio/mpeg', fileName: `${safeName(displayName || res.title)}.mp3` }, quoted ? { quoted } : undefined);
  } finally {
    fsp.unlink(res.file).catch(() => {});
  }
}

async function collectionHandler(message, sock, reply, cmd, arg) {
  const chat = message.key.remoteJid;
  const link = findLink(arg);
  if (!link) return reply(`Pega el link de la canción, álbum, playlist o podcast.\n\n${COLLECTION_USAGE}`);
  const { all, n } = collections.parseOptions(arg.replace(link, ' '));
  const cap = Math.min(n || DEFAULT_TRACKS, HARD_MAX_TRACKS);
  let podcast = cmd === '#podcast';

  const sender = digits([message.key.participant, message.key.remoteJid].find(Boolean));
  if (busyUsers.has(sender)) return reply('Ya tienes una descarga de lista en curso. Espera a que termine.');
  if (busyUsers.size >= 2) return reply('Ahora mismo hay otras listas descargándose. Intenta en unos minutos.');

  const missing = await missingToolMsg('https://youtube.com');
  if (missing) return reply(missing);

  await sendReaction(sock, message, '⏳');
  let title = '';
  let items = []; // { source: url o búsqueda, name }
  let isCollection = false;
  let total = 0;
  try {
    if (collections.SPOTIFY_RE.test(link) || collections.isSpotifyShort(link)) {
      const sp = await collections.spotifyInfo(link);
      title = sp.title;
      podcast = podcast || sp.type === 'episode' || sp.type === 'show';
      isCollection = ['album', 'playlist', 'show'].includes(sp.type);
      items = sp.items.map((i) => ({ source: i.query, name: i.name }));
      total = items.length;
    } else {
      const info = await collections.probe(link, all, Math.min(cap, HARD_MAX_TRACKS));
      title = info.title;
      isCollection = info.kind === 'collection' && !(info.entries.length === 1 && !all);
      items = info.entries.map((e) => ({ source: e.url, name: e.title }));
      total = info.count;
    }
  } catch (err) {
    logger.error(`Error leyendo la lista (${cmd}): ${err?.stderr || err?.stack || err}`);
    await sendReaction(sock, message, '❌');
    return reply(err.userMsg || friendlyError(err));
  }
  if (!items.length) {
    await sendReaction(sock, message, '❌');
    return reply('No encontré canciones en ese link.');
  }

  if (isCollection && !all) {
    await sendReaction(sock, message, '📀');
    return reply(`📀 *${title}* tiene ${total} ${podcast ? 'episodios' : 'canciones'}.\nPara descargarlas todas en MP3 (máx. ${DEFAULT_TRACKS}) escribe:\n*${cmd} ${link} all*`);
  }

  const list = isCollection ? items.slice(0, cap) : items.slice(0, 1);
  if (isCollection && total > list.length) await reply(`Voy a bajar las primeras ${list.length} de ${total}. Para más: *${cmd} <link> all ${Math.min(HARD_MAX_TRACKS, total)}*`);
  if (isCollection) await reply(`⬇️ Descargando ${list.length} ${podcast ? 'episodios' : 'canciones'} de *${title}*. Te las voy mandando en MP3; puede tardar.`);

  busyUsers.add(sender);
  (async () => {
    let ok = 0;
    const failed = [];
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      try {
        await sendTrack(sock, chat, i === 0 ? message : null, it.source, it.name, podcast);
        ok++;
      } catch (err) {
        logger.warn(`#mp3: falló "${it.name || it.source}": ${err?.userMsg || err?.stderr || err?.message}`);
        failed.push(it.name || it.source);
      }
      if (isCollection && (i + 1) % 10 === 0 && i + 1 < list.length) await reply(`Van ${i + 1} de ${list.length}...`);
      if (i + 1 < list.length) await sleep(rand(2000, 4000));
    }
    await sendReaction(sock, message, ok ? '✅' : '❌');
    if (isCollection) {
      const lines = [`✅ Listo: ${ok} de ${list.length} enviadas.`];
      if (failed.length) lines.push(`No pude con: ${failed.slice(0, 5).join(', ')}${failed.length > 5 ? ` y ${failed.length - 5} más` : ''}.`);
      await reply(lines.join('\n'));
    } else if (!ok) {
      await reply('No pude descargar esa canción. Revisa el link y prueba otra vez.');
    }
  })().catch((e) => logger.error(`#mp3: ${e?.stack || e}`)).finally(() => busyUsers.delete(sender));
}

async function handler(message, sock, reply, isGroup, body) {
  const cmd = commandOf(body);
  const chat = message.key.remoteJid;
  const arg = argsOf(body);
  if (COLLECTION.has(cmd)) return collectionHandler(message, sock, reply, cmd, arg);
  const link = findLink(arg);

  const isAudio = AUDIO.has(cmd);
  const isVideo = VIDEO.has(cmd);
  if ((isAudio || isVideo) && !arg) {
    return reply(isAudio
      ? 'Escribe el nombre de la canción o un link.\nEjemplo: *#play bad bunny monaco*'
      : 'Escribe el nombre del video o un link.\nEjemplo: *#video receta de arepas*');
  }
  if (LINKS.has(cmd) && !link) return reply(`Pega el link después del comando.\nEjemplo: *${cmd} https://...*`);

  const missing = await missingToolMsg(link || 'https://youtube.com');
  if (missing) return reply(missing);

  await sendReaction(sock, message, '⏳');
  let file;
  try {
    if (LINKS.has(cmd)) {
      // Instagram y Pinterest van por el descargador de BotStickers (instaloader / yt-dlp), el resto por yt-dlp
      const special = /instagram\.com|instagr\.am|pinterest\.|pin\.it/i.test(link);
      if (special) {
        const res = await limit(() => downloadLink(link));
        file = res.file;
        await sock.sendMessage(chat, res.isVideo ? { video: { url: file }, mimetype: 'video/mp4' } : { image: { url: file } }, { quoted: message });
      } else {
        const res = await limit(() => fetchWithYtDlp(link, 'link'));
        file = res.file;
        const ext = path.extname(file).slice(1).toLowerCase();
        await sock.sendMessage(chat, IMAGE_EXTS.has(ext) ? { image: { url: file } } : { video: { url: file }, mimetype: 'video/mp4' }, { quoted: message });
      }
    } else if (isAudio) {
      const res = await limit(() => fetchWithYtDlp(link || arg, 'audio'));
      file = res.file;
      await sock.sendMessage(chat, { audio: { url: file }, mimetype: 'audio/mpeg', fileName: `${safeName(res.title)}.mp3` }, { quoted: message });
    } else {
      const res = await limit(() => fetchWithYtDlp(link || arg, 'video'));
      file = res.file;
      await sock.sendMessage(chat, { video: { url: file }, mimetype: 'video/mp4', caption: res.title }, { quoted: message });
    }
    await sendReaction(sock, message, '✅');
  } catch (err) {
    logger.error(`Error en ${cmd}: ${err?.stderr || err?.stack || err}`);
    await sendReaction(sock, message, '❌');
    await reply(err.userMsg || friendlyError(err));
  } finally {
    if (file) fsp.unlink(file).catch(() => {});
  }
}

module.exports = {
  command: '#play',
  aliases: [...AUDIO, ...VIDEO, ...COLLECTION, ...LINKS].filter((c) => c !== '#play'),
  handler,
};
