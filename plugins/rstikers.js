'use strict';

// #rstikers — recopila TODOS los stickers de un grupo (con y sin audio) en paquetes de 60.
//   #rstikers            activa la recopilación y trata de leer también el historial del grupo
//   #rstikers lista      cuántos stickers hay y cuántos paquetes
//   #rstikers enviar n   manda el paquete n como PAQUETE DE STICKERS de WhatsApp ("Ver paquete de stickers")
//                        (#rstikers enviar todos · #rstikers enviar 1 573001234567 lo manda a ese número)
//   #rstikers zip [n]    manda el paquete n (o todos) como archivo ZIP de respaldo
//   #rstikers sueltos n  manda los stickers del paquete n uno por uno
//   #rstikers off        deja de recopilar
//   #rstikers borrar     (dueño) borra lo guardado de este grupo
// Solo admins del grupo y dueños. Los stickers se guardan en la carpeta stickerpacks/.

const logger = require('../utils/logger');
const store = require('../utils/stickerStore');
const { sendSoundSticker } = require('../utils/soundSticker');
const { sendStickerPack } = require('../utils/stickerPack');
const { argsOf, sleep } = require('../utils/extra');
const { isAdminP, senderParticipant } = require('../utils/groups');

const MAX_HISTORY_PAGES = 40; // 40 x 50 mensajes
const PUBLISHER = 'ANX CO';
const PACK_TITLE = 'ANX BOT CO'; // nombre que ve quien recibe el paquete (si hay varios: ANX BOT CO 1, 2...)
const PAGE_TIMEOUT_MS = Number(process.env.RSTIKERS_PAGE_TIMEOUT_MS) || 25 * 1000;
const working = new Set(); // grupos con una tarea larga en curso
const rand = (a, b) => a + Math.random() * (b - a);

const describe = (s) => {
  if (!s.total) return 'Todavía no hay stickers guardados.';
  const packs = s.packs.map((p) => `• Paquete ${p.n}: ${p.count} stickers${p.withAudio ? ` (${p.withAudio} con audio)` : ''}`).join('\n');
  return `Stickers guardados: *${s.total}* (${s.withAudio} con audio, ${s.total - s.withAudio} sin audio) en ${s.packs.length} ${s.packs.length === 1 ? 'paquete' : 'paquetes'} de ${store.PACK_SIZE}.\n${packs}`;
};

const tsOf = (m) => Number(typeof m?.messageTimestamp?.toNumber === 'function' ? m.messageTimestamp.toNumber() : m?.messageTimestamp) || 0;

/** Pide a WhatsApp una página de mensajes viejos del chat. Devuelve los mensajes o null si no llegan. */
function requestPage(sock, chat, key, ts) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sock.ev.off('messaging-history.set', onHistory);
      resolve(value);
    };
    const onHistory = ({ messages }) => {
      const mine = (messages || []).filter((m) => m?.key?.remoteJid === chat);
      if (mine.length) finish(mine);
    };
    const timer = setTimeout(() => finish(null), PAGE_TIMEOUT_MS);
    sock.ev.on('messaging-history.set', onHistory);
    Promise.resolve(sock.fetchMessageHistory?.(50, key, ts)).catch(() => finish(null));
    if (typeof sock.fetchMessageHistory !== 'function') finish(null);
  });
}

/** Intenta leer el historial hacia atrás. Es experimental: WhatsApp solo lo entrega si el celular principal está en línea. */
async function backfill(sock, chat, anchor) {
  let key = anchor.key;
  let ts = tsOf(anchor) || Math.floor(Date.now() / 1000);
  let seen = 0;
  let saved = 0;
  let dup = 0;
  let pages = 0;
  while (pages < MAX_HISTORY_PAGES) {
    const batch = await requestPage(sock, chat, key, ts);
    if (!batch?.length) break;
    pages++;
    seen += batch.length;
    const results = await Promise.all(batch.map((m) => store.collect(m, sock, { force: true })));
    saved += results.filter((r) => r === 'new').length;
    dup += results.filter((r) => r === 'dup').length;
    const oldest = batch.reduce((a, b) => (tsOf(b) && tsOf(b) < (tsOf(a) || Infinity) ? b : a), batch[0]);
    if (!tsOf(oldest) || oldest.key.id === key.id) break;
    key = oldest.key;
    ts = tsOf(oldest);
    await sleep(1500);
  }
  return { seen, saved, dup, pages };
}

async function handler(message, sock, reply, isGroup, body, owner) {
  if (!isGroup) return reply('Este comando solo funciona dentro de un grupo.');
  const chat = message.key.remoteJid;

  let meta;
  try { meta = await sock.groupMetadata(chat); } catch { return reply('No pude leer los datos del grupo. Prueba otra vez.'); }
  if (!owner && !isAdminP(senderParticipant(meta, message.key))) return reply('Solo los admins del grupo pueden usar este comando.');

  const [sub = '', rawN = '', rawTarget = ''] = argsOf(body).toLowerCase().split(/\s+/);
  const summary = store.summary(chat);

  if (sub === 'off' || sub === 'parar') {
    store.disable(chat);
    return reply(`Recopilación detenida. Lo guardado sigue ahí.\n${describe(store.summary(chat))}`);
  }

  if (sub === 'lista' || sub === 'estado') {
    const pending = store.seenPending(chat);
    return reply(`Recopilación: *${summary.collecting ? 'activa' : 'apagada'}*\n${describe(summary)}${pending ? `\nStickers vistos por el bot sin guardar todavía: ${pending} (escribe #rstikers para guardarlos)` : ''}\n\nUsa: #rstikers enviar <n> · #rstikers zip <n>`);
  }

  if (sub === 'borrar') {
    if (!owner) return reply('Solo los dueños pueden borrar lo guardado.');
    store.wipe(chat);
    return reply('Borré todos los stickers guardados de este grupo.');
  }

  if (sub === 'zip' || sub === 'enviar' || sub === 'sueltos') {
    if (!summary.total) return reply('Todavía no hay stickers guardados. Escribe #rstikers para empezar a recopilar.');
    if (working.has(chat)) return reply('Ya hay una tarea de stickers en curso en este grupo. Espera a que termine.');
    const all = rawN === 'todos' || (sub === 'zip' && !rawN);
    const n = Number(rawN);
    const valid = n >= 1 && n <= summary.packs.length;
    if (sub === 'sueltos' && !valid) return reply(`Escribe el número de paquete (1 a ${summary.packs.length}). Ejemplo: #rstikers sueltos 1`);
    if (sub === 'enviar' && !all && !valid) return reply(`Escribe el número de paquete (1 a ${summary.packs.length}) o "todos". Ejemplo: #rstikers enviar 1`);
    if (sub === 'zip' && !all && !valid) return reply(`Escribe un paquete del 1 al ${summary.packs.length} o "todos". Ejemplo: #rstikers zip 1`);
    const numbers = all ? summary.packs.map((p) => p.n) : [n];

    // Destino: este chat, o un número si lo escribes (#rstikers enviar 1 573001234567)
    let target = chat;
    const phone = rawTarget.replace(/\D/g, '');
    if (sub === 'enviar' && phone) {
      if (phone.length < 8 || phone.length > 15) return reply('Ese número no es válido. Escríbelo con código de país, por ejemplo 573001234567.');
      target = `${phone}@s.whatsapp.net`;
      try {
        const found = await sock.onWhatsApp(target);
        if (found?.length && !found[0].exists) return reply('Ese número no tiene WhatsApp.');
        if (found?.[0]?.jid) target = found[0].jid;
      } catch { /* si no se puede comprobar, se intenta igual */ }
    }

    working.add(chat);
    await reply(sub === 'zip'
      ? `Preparando ${numbers.length} ${numbers.length === 1 ? 'archivo ZIP' : 'archivos ZIP'}...`
      : sub === 'enviar'
        ? `Preparando ${numbers.length === 1 ? `el paquete ${n}` : `${numbers.length} paquetes`} de stickers${target === chat ? '' : ` para +${phone}`}...`
        : `Enviando los ${store.packItems(chat, n).length} stickers del paquete ${n}. Puede tardar un par de minutos.`);
    (async () => {
      try {
        if (sub === 'zip') {
          for (const pn of numbers) {
            const data = await store.buildZip(chat, pn);
            if (!data) continue;
            const safe = (meta.subject || 'grupo').replace(/[^\w\- ]+/g, '').trim().slice(0, 40) || 'grupo';
            await sock.sendMessage(chat, { document: data, mimetype: 'application/zip', fileName: `Stickers ${safe} - paquete ${pn}.zip` }, { quoted: message });
            await sleep(2000);
          }
        } else if (sub === 'enviar') {
          let sentPacks = 0;
          let silenced = 0;
          for (const pn of numbers) {
            const items = store.packItems(chat, pn);
            const stickers = [];
            for (const item of items) {
              try { stickers.push({ data: (await store.readItem(chat, item)).sticker }); if (item.audio) silenced++; } catch { /* archivo perdido: se omite */ }
            }
            if (!stickers.length) continue;
            try {
              await sendStickerPack(sock, target, {
                name: summary.packs.length === 1 ? PACK_TITLE : `${PACK_TITLE} ${pn}`,
                publisher: PUBLISHER,
                description: `Recopilado del grupo ${meta.subject || ''}`.trim(),
                stickers,
              });
              sentPacks++;
            } catch (e) {
              logger.error(`#rstikers: no pude enviar el paquete ${pn}: ${e?.stack || e}`);
              await reply(`No pude enviar el paquete ${pn} como paquete de WhatsApp (${String(e.message).slice(0, 120)}). Usa #rstikers zip ${pn} como respaldo.`);
            }
            if (numbers.length > 1) await sleep(4000);
          }
          if (sentPacks) {
            await reply(`✅ ${sentPacks === 1 ? 'Paquete enviado' : `${sentPacks} paquetes enviados`}${target === chat ? '' : ` a +${phone}`}. Toca "Ver paquete de stickers" para guardarlo y reenvíalo a quien quieras.${silenced ? `\nNota: ${silenced} sticker(s) tenían audio; en un paquete de WhatsApp van sin audio.` : ''}`);
          }
        } else {
          let sent = 0;
          for (const item of store.packItems(chat, n)) {
            try {
              const f = await store.readItem(chat, item);
              if (f.audio) await sendSoundSticker(sock, chat, { sticker: f.sticker, audio: f.audio, seconds: f.seconds, waveform: f.waveform });
              else await sock.sendMessage(chat, { sticker: f.sticker });
              sent++;
            } catch (e) { logger.warn(`#rstikers: no pude enviar un sticker: ${e.message}`); }
            await sleep(rand(1500, 2500));
          }
          await reply(`Paquete ${n} enviado (${sent} stickers).`);
        }
      } catch (e) {
        logger.error(`#rstikers: ${e?.stack || e}`);
        await reply('Algo falló mientras enviaba. Prueba otra vez.');
      } finally {
        working.delete(chat);
      }
    })();
    return;
  }

  // #rstikers → empezar a recopilar + leer historial
  if (working.has(chat)) return reply('Ya estoy revisando el historial de este grupo. Espera a que termine.');
  store.enable(chat, meta.subject);
  await reply('*📦 Recopilación activada.* Espere mientras se revisa el chat grupal.');

  working.add(chat);
  (async () => {
    try {
      // 1) Stickers que el bot ya había visto en este grupo (aunque se hayan mandado antes de activar esto)
      const seen = await store.ingestSeen(chat);
      // 2) Historial anterior que WhatsApp quiera entregar (experimental)
      const hist = await backfill(sock, chat, message);
      const s2 = store.summary(chat);
      const nuevos = seen.saved + hist.saved;
      const lines = ['✅ *Revisión terminada.*', `• Stickers nuevos guardados: ${nuevos}`];
      const repetidos = seen.dup + (hist.seen ? hist.dup : 0);
      if (repetidos) lines.push(`• Repetidos omitidos (misma imagen): ${repetidos}`);
      if (seen.failed) lines.push(`• No se pudieron bajar (ya vencidos en WhatsApp): ${seen.failed}`);
      if (!hist.seen) lines.push('• El historial anterior no me lo entregó WhatsApp; guardo todo lo que se mande desde ahora.');
      await reply(`${lines.join('\n')}\n\n${describe(s2)}\n\nUsa #rstikers enviar <n> para recibir un paquete de stickers de WhatsApp.`);
    } catch (e) {
      logger.error(`#rstikers revisión: ${e?.stack || e}`);
      await reply('No pude terminar la revisión, pero la recopilación de stickers nuevos sigue activa.');
    } finally {
      working.delete(chat);
    }
  })();
}

module.exports = { command: '#rstikers', aliases: ['#rstickers', '#recopilar'], handler };
