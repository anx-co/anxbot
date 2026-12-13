'use strict';

// Álbumes, playlists y podcasts: saber qué hay dentro de un link.
//  - YouTube, YouTube Music, SoundCloud, Bandcamp, etc.: lo lista yt-dlp (sin bajar nada).
//  - Spotify: no se puede bajar directo (tiene DRM). Se lee la lista de canciones/episodios del link y
//    cada una se busca en YouTube.

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { ytDlpPath } = require('./linkMedia');

const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';
const COOKIES = path.join(__dirname, '..', 'config', 'cookies.txt');
const SPOTIFY_RE = /open\.spotify\.com\/(?:intl-[a-z-]+\/)?(track|album|playlist|episode|show)\/([A-Za-z0-9]+)/i;

const isSpotifyShort = (url) => /^https?:\/\/(spotify\.link|spoti\.fi)\//i.test(url);

/** "link all 50" → { all: true, n: 50 } */
function parseOptions(rest) {
  const tokens = String(rest || '').toLowerCase().split(/\s+/).filter(Boolean);
  const all = tokens.some((t) => /^(all|todo|todos|todas|completo)$/.test(t));
  const num = tokens.map((t) => Number(t)).find((n) => Number.isInteger(n) && n > 0);
  return { all, n: num || 0 };
}

function runYtDlp(args, timeout = 90 * 1000) {
  return new Promise((resolve, reject) => {
    execFile(ytDlpPath(), args, { timeout, maxBuffer: 40 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) { err.stderr = String(stderr || ''); return reject(err); }
      resolve(String(stdout || ''));
    });
  });
}

/** Mira el link con yt-dlp. Devuelve { kind: 'single' | 'collection', title, entries: [{ url, title }], count }. */
async function probe(url, wantAll, limit) {
  const args = [
    '-J', '--flat-playlist', '--no-warnings', '--playlist-end', String(limit),
    ...(wantAll ? [] : ['--no-playlist']),
    ...(fs.existsSync(COOKIES) ? ['--cookies', COOKIES] : []),
    '--', url,
  ];
  const info = JSON.parse(await runYtDlp(args));
  const entries = Array.isArray(info.entries) ? info.entries.filter(Boolean) : null;
  if (info._type !== 'playlist' || !entries) {
    return { kind: 'single', title: info.title || '', entries: [{ url: info.webpage_url || url, title: info.title || '' }], count: 1 };
  }
  const list = entries.map((e) => {
    let u = e.url || e.webpage_url || '';
    if (u && !/^https?:\/\//i.test(u) && e.id) u = `https://www.youtube.com/watch?v=${e.id}`;
    if (!u && e.id) u = `https://www.youtube.com/watch?v=${e.id}`;
    return { url: u, title: e.title || '' };
  }).filter((e) => e.url);
  return { kind: 'collection', title: info.title || 'Lista', entries: list, count: Number(info.playlist_count) || list.length };
}

function findEntity(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 12) return null;
  if (node.entity && typeof node.entity === 'object') return node.entity;
  for (const v of Object.values(node)) {
    const found = findEntity(v, depth + 1);
    if (found) return found;
  }
  return null;
}

/** Lee un link de Spotify (sin cuenta ni clave) y devuelve { type, title, items: [{ query, name }] }. */
async function spotifyInfo(url) {
  let finalUrl = url;
  if (isSpotifyShort(url)) {
    const r = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(20000) });
    finalUrl = r.url;
  }
  const m = finalUrl.match(SPOTIFY_RE);
  if (!m) throw Object.assign(new Error('link de spotify no válido'), { userMsg: 'Ese link de Spotify no es de una canción, álbum, playlist o podcast.' });
  const [, type, id] = m;
  const res = await fetch(`https://open.spotify.com/embed/${type}/${id}`, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'es,en;q=0.8' }, signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw Object.assign(new Error(`spotify HTTP ${res.status}`), { userMsg: 'No pude leer ese link de Spotify ahora. Prueba otra vez.' });
  return parseSpotifyHtml(await res.text(), type);
}

function parseSpotifyHtml(html, type) {
  const script = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (!script) throw Object.assign(new Error('spotify sin datos'), { userMsg: 'No pude leer la lista de ese link de Spotify. Prueba con un link de YouTube Music.' });
  const entity = findEntity(JSON.parse(script[1]));
  if (!entity) throw Object.assign(new Error('spotify sin entity'), { userMsg: 'No pude leer la lista de ese link de Spotify. Prueba con un link de YouTube Music.' });

  const title = entity.title || entity.name || 'Spotify';
  const artistOf = (t) => t.subtitle || (Array.isArray(t.artists) ? t.artists.map((a) => a.name).join(', ') : '') || '';
  const rows = entity.trackList || entity.episodes?.items || entity.tracks?.items;
  if (Array.isArray(rows) && rows.length) {
    const items = rows.map((t) => {
      const name = t.title || t.name || '';
      const artist = artistOf(t) || (type === 'show' ? title : '');
      return { name: artist ? `${artist} - ${name}` : name, query: `${artist} ${name}`.trim() };
    }).filter((i) => i.query);
    return { type, title, items };
  }
  const artist = artistOf(entity);
  const name = entity.name || entity.title || '';
  if (!name) throw Object.assign(new Error('spotify vacío'), { userMsg: 'No encontré canciones en ese link de Spotify.' });
  return { type, title, items: [{ name: artist ? `${artist} - ${name}` : name, query: `${artist} ${name}`.trim() }] };
}

module.exports = { probe, spotifyInfo, parseSpotifyHtml, parseOptions, SPOTIFY_RE, isSpotifyShort };
