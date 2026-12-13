'use strict';

// FUNCIONES EXPERIMENTALES — útiles, pero dependen de servicios gratuitos de internet y pueden fallar.
//   #clima <ciudad>            #traducir <idioma> <texto>     #wiki <tema>
//   #acortar <link>            #qr <texto>                    #ia <pregunta>
//   #calc <operación>          #dado [caras]                  #moneda
//   #elegir a, b, c            #sorteo [n]                    #encuesta Pregunta | op1 | op2

const logger = require('../utils/logger');
const { sendReaction } = require('../utils/common');
const { argsOf, commandOf, quotedText } = require('../utils/extra');
const { botParticipant, digits } = require('../utils/groups');

const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';
const TIMEOUT = 20 * 1000;

async function getJson(url, timeout = TIMEOUT) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(timeout) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function getText(url, timeout = TIMEOUT) {
  const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(timeout) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

// ---------- #calc: calculadora segura (no usa eval) ----------
const FUNCS = { sqrt: Math.sqrt, abs: Math.abs, round: Math.round, floor: Math.floor, ceil: Math.ceil, sin: Math.sin, cos: Math.cos, tan: Math.tan, ln: Math.log, log: Math.log10, exp: Math.exp };
const CONSTS = { pi: Math.PI, e: Math.E };

function calculate(input) {
  const src = String(input).toLowerCase().replace(/×/g, '*').replace(/÷/g, '/').replace(/\*\*/g, '^').replace(/,/g, '.').replace(/\s+/g, '');
  if (!src || src.length > 120 || !/^[0-9a-z.+\-*/^%()]+$/.test(src)) throw new Error('Operación no válida');
  let i = 0;
  let depth = 0;
  const peek = () => src[i];
  const expr = () => {
    let v = term();
    while (peek() === '+' || peek() === '-') v = src[i++] === '+' ? v + term() : v - term();
    return v;
  };
  const term = () => {
    let v = unary();
    while (peek() === '*' || peek() === '/' || peek() === '%') {
      const op = src[i++];
      const r = unary();
      v = op === '*' ? v * r : op === '/' ? v / r : v % r;
    }
    return v;
  };
  // El signo menos va por encima de la potencia: -3^2 = -(3^2) = -9, y 2^-3 también funciona.
  const unary = () => {
    if (peek() === '-') { i++; return -unary(); }
    if (peek() === '+') { i++; return unary(); }
    return power();
  };
  const power = () => {
    const b = primary();
    if (peek() === '^') { i++; return b ** unary(); }
    return b;
  };
  const primary = () => {
    if (++depth > 40) throw new Error('Muy anidada');
    let v;
    if (peek() === '(') {
      i++;
      v = expr();
      if (peek() !== ')') throw new Error('Falta cerrar un paréntesis');
      i++;
    } else if (/[0-9.]/.test(peek() || '')) {
      const m = src.slice(i).match(/^\d*\.?\d+(e[+-]?\d+)?|^\d+\.?/);
      if (!m) throw new Error('Número no válido');
      v = Number(m[0]);
      i += m[0].length;
    } else if (/[a-z]/.test(peek() || '')) {
      const m = src.slice(i).match(/^[a-z]+/)[0];
      i += m.length;
      if (m in CONSTS) v = CONSTS[m];
      else if (m in FUNCS && peek() === '(') { i++; v = FUNCS[m](expr()); if (peek() !== ')') throw new Error('Falta cerrar un paréntesis'); i++; }
      else throw new Error(`No conozco "${m}"`);
    } else throw new Error('Operación no válida');
    depth--;
    return v;
  };
  const result = expr();
  if (i !== src.length) throw new Error('Operación no válida');
  if (!Number.isFinite(result)) throw new Error('El resultado no es un número');
  return Math.round(result * 1e10) / 1e10;
}

// ---------- #clima ----------
const WEATHER = [
  [[0], '☀️ Despejado'], [[1, 2], '🌤️ Algo nublado'], [[3], '☁️ Nublado'], [[45, 48], '🌫️ Niebla'],
  [[51, 53, 55, 56, 57], '🌦️ Llovizna'], [[61, 63, 65, 66, 67], '🌧️ Lluvia'], [[71, 73, 75, 77, 85, 86], '❄️ Nieve'],
  [[80, 81, 82], '🌧️ Chubascos'], [[95, 96, 99], '⛈️ Tormenta'],
];
const weatherText = (code) => (WEATHER.find(([codes]) => codes.includes(code)) || [null, '🌡️ —'])[1];

async function weather(city) {
  const geo = await getJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=es&format=json`);
  const place = geo.results?.[0];
  if (!place) return null;
  const d = await getJson(`https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code&timezone=auto&forecast_days=3`);
  const c = d.current;
  const days = (d.daily?.time || []).map((t, i) => {
    const name = i === 0 ? 'Hoy' : i === 1 ? 'Mañana' : new Date(`${t}T12:00:00`).toLocaleDateString('es', { weekday: 'long' });
    return `• ${name}: ${Math.round(d.daily.temperature_2m_min[i])}° / ${Math.round(d.daily.temperature_2m_max[i])}° · ${weatherText(d.daily.weather_code[i])} · lluvia ${d.daily.precipitation_probability_max[i] ?? 0}%`;
  });
  return [
    `*${place.name}${place.admin1 ? `, ${place.admin1}` : ''}${place.country ? ` (${place.country})` : ''}*`,
    `${weatherText(c.weather_code)} · ${Math.round(c.temperature_2m)}°C (sensación ${Math.round(c.apparent_temperature)}°C)`,
    `💧 Humedad ${c.relative_humidity_2m}% · 💨 Viento ${Math.round(c.wind_speed_10m)} km/h`,
    '', ...days,
  ].join('\n');
}

// ---------- #traducir ----------
const LANGS = { español: 'es', espanol: 'es', ingles: 'en', inglés: 'en', portugues: 'pt', portugués: 'pt', frances: 'fr', francés: 'fr', aleman: 'de', alemán: 'de', italiano: 'it', japones: 'ja', japonés: 'ja', chino: 'zh-CN', ruso: 'ru', arabe: 'ar', árabe: 'ar', coreano: 'ko', catalan: 'ca', catalán: 'ca', latin: 'la', latín: 'la' };

async function translate(text, tl) {
  const data = await getJson(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(text)}`);
  const out = (data[0] || []).map((p) => p[0]).join('');
  if (!out) throw new Error('sin traducción');
  return { out, from: data[2] };
}

// ---------- #wiki ----------
async function wiki(topic) {
  const s = await getJson(`https://es.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(topic)}&limit=1&namespace=0&format=json`);
  const title = s[1]?.[0];
  if (!title) return null;
  const d = await getJson(`https://es.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`);
  return `*${d.title}*\n${(d.extract || 'Sin resumen.').slice(0, 900)}${(d.extract || '').length > 900 ? '…' : ''}\n\n${d.content_urls?.desktop?.page || s[3]?.[0] || ''}`;
}

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

async function handler(message, sock, reply, isGroup, body) {
  const cmd = commandOf(body);
  const arg = argsOf(body);
  const chat = message.key.remoteJid;

  try {
    switch (cmd) {
      case '#calc': case '#calcular': {
        if (!arg) return reply('Escribe la operación. Ejemplos:\n*#calc 12*(3+4)*\n*#calc sqrt(144)+2^3*');
        try { return await reply(`🧮 ${arg} = *${calculate(arg)}*`); } catch (e) { return await reply(`No pude calcularlo: ${e.message}.`); }
      }

      case '#dado': {
        const faces = Math.min(Math.max(parseInt(arg, 10) || 6, 2), 1000);
        return await reply(`🎲 Dado de ${faces} caras: *${1 + Math.floor(Math.random() * faces)}*`);
      }
      case '#moneda': return await reply(`🪙 ${pick(['*Cara*', '*Sello*'])}`);

      case '#elegir': {
        const options = arg.split(/\s*[,|]\s*|\s+o\s+/i).map((o) => o.trim()).filter(Boolean);
        if (options.length < 2) return await reply('Dame al menos dos opciones. Ejemplo: *#elegir pizza, tacos, sushi*');
        return await reply(`🤔 Elijo: *${pick(options)}*`);
      }

      case '#qr': {
        const text = arg || quotedText(message);
        if (!text) return await reply('Escribe el texto o link. Ejemplo: *#qr https://google.com*');
        if (text.length > 900) return await reply('El texto es muy largo para un QR (máximo 900 letras).');
        const QRCode = require('qrcode');
        const image = await QRCode.toBuffer(text, { width: 512, margin: 2 });
        return await sock.sendMessage(chat, { image, caption: 'Aquí tienes tu QR.' }, { quoted: message });
      }

      case '#acortar': {
        const url = arg.match(/https?:\/\/\S+/i)?.[0];
        if (!url) return await reply('Pega el link completo. Ejemplo: *#acortar https://sitio.com/pagina-larga*');
        const short = (await getText(`https://is.gd/create.php?format=simple&url=${encodeURIComponent(url)}`)).trim();
        if (!/^https?:\/\//.test(short)) throw new Error(short.slice(0, 100));
        return await reply(`🔗 ${short}`);
      }

      case '#clima': {
        if (!arg) return await reply('Escribe la ciudad. Ejemplo: *#clima Mocoa*');
        await sendReaction(sock, message, '🌡️');
        const text = await weather(arg);
        return await reply(text || `No encontré la ciudad "${arg}". Prueba escribiéndola de otra forma.`);
      }

      case '#traducir': case '#tr': {
        const m = arg.match(/^(\S+)\s+([\s\S]+)$/);
        const quoted = quotedText(message);
        let lang = m?.[1]?.toLowerCase();
        let text = m?.[2];
        if (!text && arg && quoted) { lang = arg.toLowerCase(); text = quoted; }
        if (!lang || !text) return await reply('Uso: *#traducir en hola, ¿cómo estás?*  (o responde a un mensaje con *#traducir en*)\nIdiomas: es, en, pt, fr, de, it, ja, zh-CN, ru, ar, ko… o su nombre en español.');
        const tl = LANGS[lang] || lang;
        if (!/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(tl)) return await reply('No reconozco ese idioma. Usa su código (en, es, pt, fr...) o su nombre.');
        const r = await translate(text.slice(0, 1500), tl);
        return await reply(`🌐 (${r.from} → ${tl})\n${r.out}`);
      }

      case '#wiki': {
        if (!arg) return await reply('Escribe el tema. Ejemplo: *#wiki Gabriel García Márquez*');
        const text = await wiki(arg);
        return await reply(text || `No encontré nada en Wikipedia sobre "${arg}".`);
      }

      case '#ia': case '#ai': {
        const q = arg || quotedText(message);
        if (!q) return await reply('Escribe tu pregunta. Ejemplo: *#ia ¿cómo se hace un buen café?*');
        if (q.length > 800) return await reply('La pregunta es muy larga (máximo 800 letras).');
        await sendReaction(sock, message, '🤖');
        const system = 'Eres un asistente de WhatsApp. Responde en español, claro y breve (máximo 6 líneas).';
        const text = (await getText(`https://text.pollinations.ai/${encodeURIComponent(q)}?system=${encodeURIComponent(system)}`, 45 * 1000)).trim();
        if (!text) throw new Error('respuesta vacía');
        return await reply(text.slice(0, 3000));
      }

      case '#encuesta': case '#poll': {
        const parts = arg.split('|').map((p) => p.trim()).filter(Boolean);
        if (parts.length < 3) return await reply('Uso: *#encuesta ¿Qué comemos? | Pizza | Tacos | Sushi*\n(la pregunta y de 2 a 12 opciones separadas por |)');
        const [name, ...values] = parts;
        if (values.length > 12) return await reply('Máximo 12 opciones.');
        return await sock.sendMessage(chat, { poll: { name: name.slice(0, 250), values: values.map((v) => v.slice(0, 100)), selectableCount: 1 } });
      }

      case '#sorteo': {
        if (!isGroup) return await reply('El sorteo solo funciona en grupos.');
        const meta = await sock.groupMetadata(chat);
        const me = botParticipant(meta, sock);
        const pool = meta.participants.filter((p) => p !== me);
        const n = Math.min(Math.max(parseInt(arg, 10) || 1, 1), Math.min(10, pool.length));
        if (!pool.length) return await reply('No hay a quién sortear.');
        const winners = [...pool].sort(() => Math.random() - 0.5).slice(0, n);
        return await sock.sendMessage(chat, {
          text: `🎉 *Sorteo*\n${winners.length === 1 ? 'Ganador' : 'Ganadores'}: ${winners.map((w) => `@${digits(w.id)}`).join(' ')}`,
          mentions: winners.map((w) => w.id),
        }, { quoted: message });
      }
    }
  } catch (e) {
    logger.warn(`${cmd}: ${e?.message || e}`);
    return reply(['#clima', '#traducir', '#tr', '#wiki', '#acortar', '#ia', '#ai'].includes(cmd)
      ? 'El servicio no respondió ahora. Prueba otra vez en un momento.'
      : 'No pude hacerlo. Revisa cómo lo escribiste y prueba otra vez.');
  }
}

module.exports = {
  command: '#calc',
  aliases: ['#calcular', '#dado', '#moneda', '#elegir', '#qr', '#acortar', '#clima', '#traducir', '#tr', '#wiki', '#ia', '#ai', '#encuesta', '#poll', '#sorteo'],
  handler,
  calculate,
};
