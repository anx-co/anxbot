'use strict';

// #rendimiento → CPU, RAM, temperatura y acciones hechas por el bot.

const os = require('os');
const fs = require('fs');
const { execFile } = require('child_process');
const stats = require('../utils/stats');
const { clock, duration } = require('../utils/timefmt');
const { sleep } = require('../utils/extra');

const gb = (b) => (b / 1024 ** 3).toFixed(1);
const mb = (b) => Math.round(b / 1024 ** 2);

function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const c of os.cpus()) {
    for (const k of Object.keys(c.times)) total += c.times[k];
    idle += c.times.idle;
  }
  return { idle, total };
}

/** Mide ~1 s: uso total del equipo y uso del bot (% de un núcleo). */
async function cpuUsage() {
  const a = cpuTimes();
  const p0 = process.cpuUsage();
  const t0 = process.hrtime.bigint();
  await sleep(1000);
  const b = cpuTimes();
  const p1 = process.cpuUsage(p0);
  const elapsedUs = Number(process.hrtime.bigint() - t0) / 1000;
  const totalDiff = b.total - a.total;
  const system = totalDiff > 0 ? Math.round((1 - (b.idle - a.idle) / totalDiff) * 100) : 0;
  const bot = Math.round(((p1.user + p1.system) / elapsedUs) * 100);
  return { system: Math.max(0, Math.min(100, system)), bot: Math.max(0, bot) };
}

const run = (cmd, args) => new Promise((resolve) => {
  execFile(cmd, args, { timeout: 4000, windowsHide: true }, (err, out) => resolve(err ? '' : String(out)));
});

async function temperature() {
  // Linux / Android: zonas térmicas del sistema
  try {
    const dir = '/sys/class/thermal';
    const temps = fs.readdirSync(dir).filter((n) => n.startsWith('thermal_zone')).map((n) => {
      try { return Number(fs.readFileSync(`${dir}/${n}/temp`, 'utf8')) / 1000; } catch { return NaN; }
    }).filter((t) => t > 0 && t < 150);
    if (temps.length) return `${Math.round(Math.max(...temps))} °C`;
  } catch {}
  // Termux con la app Termux:API: temperatura de la batería
  if (process.env.PREFIX && process.env.PREFIX.includes('com.termux')) {
    try {
      const j = JSON.parse(await run('termux-battery-status', []));
      if (typeof j.temperature === 'number') return `${Math.round(j.temperature)} °C (batería)`;
    } catch {}
  }
  // Windows (suele necesitar permisos de administrador)
  if (process.platform === 'win32') {
    const out = await run('powershell', ['-NoProfile', '-Command',
      '(Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction Stop | Select-Object -First 1).CurrentTemperature']);
    const k = Number(out.trim());
    if (k > 2000) return `${Math.round(k / 10 - 273.15)} °C`;
  }
  return null;
}

async function handler(message, sock, reply) {
  const [cpu, temp] = await Promise.all([cpuUsage(), temperature()]);
  const total = os.totalmem();
  const used = total - os.freemem();
  const mem = process.memoryUsage();
  const upMs = process.uptime() * 1000;
  const started = new Date(Date.now() - upMs);
  const { commands } = stats.totals();
  const subs = global.__bot?.subbots?.list?.() || [];
  const subsOnline = subs.filter((s) => s.status === 'online').length;

  return reply([
    '*Rendimiento del bot*',
    `⏱️ En línea: ${duration(upMs)} (desde ${clock(started)})`,
    `🧠 CPU: equipo ${cpu.system}% | bot ${cpu.bot}% (${os.cpus().length} núcleos)`,
    `💾 RAM: equipo ${gb(used)}/${gb(total)} GB (${Math.round((used / total) * 100)}%) | bot ${mb(mem.rss)} MB`,
    `🌡️ Temperatura: ${temp || 'no disponible en este equipo'}`,
    `⚙️ Acciones: ${stats.session.commands} comandos en esta sesión · ${commands} en total`,
    `🤖 Subbots: ${subsOnline} en línea de ${subs.length}`,
    `🖥️ Node ${process.version} · ${process.platform}`,
  ].join('\n'));
}

module.exports = { command: '#rendimiento', aliases: ['#estado', '#status', '#ping'], handler };
