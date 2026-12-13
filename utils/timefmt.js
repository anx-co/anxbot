'use strict';

// Horas y duraciones para los mensajes del bot. Zona horaria: BOT_TIMEZONE (por defecto Colombia).

const TZ = process.env.BOT_TIMEZONE || 'America/Bogota';

function parts(date) {
  const f = new Intl.DateTimeFormat('es-CO', {
    timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  return Object.fromEntries(f.formatToParts(date).map((p) => [p.type, p.value]));
}

/** "14:02:11" (o "03/12 14:02:11" si withDate). */
function clock(date, withDate = false) {
  const p = parts(date);
  return `${withDate ? `${p.day}/${p.month} ` : ''}${p.hour}:${p.minute}:${p.second}`;
}

const sameDay = (a, b) => { const x = parts(a); const y = parts(b); return x.day === y.day && x.month === y.month && x.year === y.year; };

/** "02:28:34" o "1d 03:12:44" */
function duration(ms) {
  const t = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(t / 86400);
  const pad = (n) => String(n).padStart(2, '0');
  const hms = `${pad(Math.floor((t % 86400) / 3600))}:${pad(Math.floor((t % 3600) / 60))}:${pad(t % 60)}`;
  return d ? `${d}d ${hms}` : hms;
}

module.exports = { clock, sameDay, duration, TZ };
