'use strict';

/**
 * #logcanal on|off — solo dueños.
 *
 * Con el registro en vivo activo, TODO lo que el bot escribe en la consola (iniciar.bat / start.sh:
 * logger, console.log, errores, avisos de Node) se manda también al canal de WhatsApp
 * "BOT ANX REGISTROS", agrupado en mensajes de texto monoespaciado.
 *
 *   #logcanal                    estado actual
 *   #logcanal on                 activa (necesita el canal ya configurado)
 *   #logcanal on <link del canal>    configura el canal y activa
 *   #logcanal off                desactiva
 *   #logcanal canal <link>       solo cambia el canal (sin activar ni desactivar)
 *
 * El link es el de "Compartir canal": https://whatsapp.com/channel/XXXXXXXX
 * (también sirve el ID completo: 1203630...@newsletter). El bot debe ser ADMIN del canal.
 *
 * Funcionamiento: al cargarse el plugin (arranque del bot) se engancha UNA sola vez a
 * process.stdout / process.stderr. La consola sigue exactamente igual; solo se copian las líneas.
 * El estado se guarda en config/settings.json (logCanal, logCanalJid), así que si el bot se reinicia
 * con el registro activo, sigue enviando solo.
 */

const { argsOf } = require('../utils/extra');
const { getSetting, setSetting } = require('../config/settings');

const FLUSH_MS = Number(process.env.LOGCANAL_FLUSH_MS) || 8000;   // cada cuánto se envía lo acumulado
const MAX_CHARS = 3500;        // tamaño máximo de cada mensaje
const MAX_LINES = 2000;        // si se acumulan más (bot desconectado, bucle de errores) se descartan las más viejas
const MAX_LINE_CHARS = 1000;
const RETRY_MS = 30 * 1000;    // espera después de un fallo de envío

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const QR_BLOCKS = /^[\s█▄▀▌▐░▒▓]+$/;
const PAIRING = /(c[oó]digo de vinculaci[oó]n:\s*)\S+/i;

// Estado único aunque #actualizar vuelva a cargar este archivo.
const st = global.__logCanal || (global.__logCanal = {
  installed: false, lines: [], dropped: 0, timer: null, flushing: false,
  failedUntil: 0, failing: false, capture: null, out: null, err: null,
});

const jidOf = () => {
  const jid = getSetting('logCanalJid');
  return typeof jid === 'string' && jid.endsWith('@newsletter') ? jid : null;
};
const enabled = () => getSetting('logCanal') === true && !!jidOf();
const mainSock = () => global.__bot?.getSock?.('main') || null;

/** Avisos propios: se escriben por la salida original para que no vuelvan a entrar al canal. */
function note(text) {
  const write = st.err || process.stderr.write.bind(process.stderr);
  try { write(`[logcanal] ${text}\n`); } catch {}
}

// ───────────────────────── captura de la consola ─────────────────────────

function capture(chunk) {
  if (!enabled()) return;
  let text;
  if (typeof chunk === 'string') text = chunk;
  else if (chunk instanceof Uint8Array) text = Buffer.from(chunk).toString('utf8');
  else return;
  // Barra de "Cargando mensajes": se redibuja cada 150 ms y no es registro.
  if (text.startsWith('\r') || text.startsWith('Cargando mensajes')) return;

  for (let line of text.replace(ANSI, '').replace(/\r/g, '').split('\n')) {
    line = line.trimEnd();
    if (!line.trim() || QR_BLOCKS.test(line) || line.includes('[logcanal]')) continue;
    line = line.replace(PAIRING, '$1(oculto)').replace(/```/g, "'''");
    if (line.length > MAX_LINE_CHARS) line = `${line.slice(0, MAX_LINE_CHARS)}…`;
    st.lines.push(line);
  }
  if (st.lines.length > MAX_LINES) {
    const extra = st.lines.length - MAX_LINES;
    st.lines.splice(0, extra);
    st.dropped += extra;
  }
}

function install() {
  if (!st.installed) {
    st.installed = true;
    for (const name of ['stdout', 'stderr']) {
      const stream = process[name];
      const original = stream.write.bind(stream);
      st[name === 'stdout' ? 'out' : 'err'] = original;
      stream.write = (chunk, ...rest) => {
        try { st.capture?.(chunk); } catch {}
        return original(chunk, ...rest);
      };
    }
  }
  st.capture = capture;                       // siempre la versión más nueva del código
  clearInterval(st.timer);
  st.timer = setInterval(() => { flush().catch(() => {}); }, FLUSH_MS);
  st.timer.unref?.();
}

// ───────────────────────── envío al canal ─────────────────────────

function takeChunk() {
  const lines = [];
  let size = 0;
  if (st.dropped) {
    lines.push(`⚠ Se omitieron ${st.dropped} líneas por exceso de registros.`);
    size += lines[0].length + 1;
    st.dropped = 0;
  }
  while (st.lines.length && (!lines.length || size + st.lines[0].length + 1 <= MAX_CHARS)) {
    const line = st.lines.shift();
    lines.push(line);
    size += line.length + 1;
  }
  return lines;
}

async function flush() {
  if (st.flushing || !st.lines.length || !enabled() || Date.now() < st.failedUntil) return;
  const sock = mainSock();
  if (!sock) return;                          // desconectado: se acumula y sale al reconectar
  const jid = jidOf();
  st.flushing = true;
  try {
    while (st.lines.length && enabled()) {
      const chunk = takeChunk();
      try {
        await sock.sendMessage(jid, { text: `\`\`\`\n${chunk.join('\n')}\n\`\`\`` });
        st.failing = false;
      } catch (e) {
        st.lines.unshift(...chunk);
        st.failedUntil = Date.now() + RETRY_MS;
        if (!st.failing) {
          st.failing = true;
          note(`No pude enviar al canal (${e?.message || e}). Reintento en ${RETRY_MS / 1000} s. Revisa que el bot siga siendo admin.`);
        }
        break;
      }
    }
  } finally {
    st.flushing = false;
  }
}

// ───────────────────────── canal ─────────────────────────

function parseChannel(text) {
  const jid = text.match(/\b(\d{8,}@newsletter)\b/);
  if (jid) return { type: 'jid', key: jid[1] };
  const invite = text.match(/whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/i);
  if (invite) return { type: 'invite', key: invite[1] };
  return null;
}

async function resolveChannel(sock, text) {
  const parsed = parseChannel(text);
  if (!parsed) return { error: 'Pásame el link del canal (el de "Compartir canal": https://whatsapp.com/channel/...) o su ID (...@newsletter).' };
  let md;
  try {
    md = await sock.newsletterMetadata(parsed.type, parsed.key);
  } catch (e) {
    return { error: `No pude abrir ese canal (${e?.message || 'error'}). Revisa el link.` };
  }
  const jid = md?.id || (parsed.type === 'jid' ? parsed.key : null);
  if (!jid || !String(jid).endsWith('@newsletter')) return { error: 'No encontré ese canal. Revisa el link.' };
  const name = md?.thread_metadata?.name?.text || md?.name || jid;
  const role = String(md?.viewer_metadata?.role || md?.viewer_metadata?.viewer_role || '').toUpperCase();
  return { jid, name, role };
}

const roleWarning = (role) => (role && !['ADMIN', 'OWNER'].includes(role)
  ? `\n⚠ El bot figura como "${role.toLowerCase()}" en ese canal; para escribir tiene que ser admin.`
  : '');

// ───────────────────────── comando ─────────────────────────

const HELP = [
  '*Registro en vivo en el canal*',
  '• *#logcanal on* — activa (envía lo mismo que ves en la consola)',
  '• *#logcanal off* — desactiva',
  '• *#logcanal on <link del canal>* — configura el canal y activa',
  '• *#logcanal canal <link>* — solo cambia el canal',
].join('\n');

function statusText() {
  const on = enabled();
  const jid = jidOf();
  return `Registro en el canal: *${on ? 'ACTIVO' : 'apagado'}*\nCanal: ${jid || 'sin configurar'}${on ? `\nPendientes por enviar: ${st.lines.length} líneas` : ''}\n\n${HELP}`;
}

async function handler(message, _sock, reply, _isGroup, body) {
  const args = argsOf(body);
  const [action = '', ...restWords] = args.split(/\s+/);
  const rest = restWords.join(' ');
  const act = action.toLowerCase();
  const main = mainSock();

  if (!act || act === 'estado' || act === 'status') return reply(statusText());
  if (!['on', 'off', 'canal', 'channel'].includes(act)) return reply(`No entendí.\n\n${HELP}`);
  if (!main) return reply('El bot principal no está conectado ahora mismo. Prueba en un momento.');

  if (act === 'off') {
    if (!enabled()) { setSetting('logCanal', false); return reply('El registro en el canal ya estaba apagado.'); }
    const jid = jidOf();
    setSetting('logCanal', false);
    st.lines.length = 0;
    st.dropped = 0;
    try { await main.sendMessage(jid, { text: '⛔ Registro en vivo desactivado.' }); } catch {}
    return reply('Listo, ya no envío el registro al canal. La consola sigue igual.');
  }

  let warning = '';
  let name = null;
  if (rest) {
    const found = await resolveChannel(main, rest);
    if (found.error) return reply(found.error);
    setSetting('logCanalJid', found.jid);
    name = found.name;
    warning = roleWarning(found.role);
  }
  if (act === 'canal' || act === 'channel') {
    if (!rest) return reply(`Canal actual: ${jidOf() || 'sin configurar'}\nPara cambiarlo: *#logcanal canal <link>*`);
    return reply(`Canal guardado: *${name}*.${warning}\nUsa *#logcanal on* para activar el registro.`);
  }

  // act === 'on'
  const jid = jidOf();
  if (!jid) return reply('Falta el canal. Usa: *#logcanal on <link del canal BOT ANX REGISTROS>* (solo la primera vez).');
  if (enabled() && !rest) return reply('El registro en el canal ya estaba activo.');
  try {
    await main.sendMessage(jid, { text: '✅ Registro en vivo activado. Desde ahora llega aquí lo que sale en la consola del bot.' });
  } catch (e) {
    return reply(`No pude escribir en el canal (${e?.message || 'error'}). Revisa que el bot sea *admin* de ese canal y que el link sea el correcto.`);
  }
  st.lines.length = 0;
  st.dropped = 0;
  st.failedUntil = 0;
  setSetting('logCanal', true);
  return reply(`Registro en vivo *activado*${name ? ` en *${name}*` : ''}. Para apagarlo: *#logcanal off*.${warning}`);
}

install();

module.exports = {
  command: '#logcanal',
  aliases: ['#logchannel', '#registros'],
  ownerOnly: true,
  handler,
  _internals: { st, capture, flush, takeChunk, parseChannel },
};
