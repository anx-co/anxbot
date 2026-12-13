'use strict';

// Registro de uso: cuenta cuántos comandos ejecuta cada persona. Se guarda en config/stats.json.

const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'config', 'stats.json');

function load() {
  try {
    const d = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return { since: d.since || Date.now(), users: d.users || {}, cmds: d.cmds || {} };
  } catch {
    return { since: Date.now(), users: {}, cmds: {} };
  }
}

const data = load();
const session = { since: Date.now(), commands: 0 };
let timer = null;

function save() {
  clearTimeout(timer);
  timer = null;
  try {
    fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(data));
    fs.renameSync(`${FILE}.tmp`, FILE);
  } catch {}
}

function scheduleSave() {
  if (timer) return;
  timer = setTimeout(save, 10 * 1000);
  timer.unref?.();
}

process.on('exit', () => { if (timer) save(); });

/** Anota un comando. phone/lid: solo dígitos (cualquiera puede faltar). */
function record({ phone, lid, name, cmd }) {
  const key = phone || lid;
  if (!key) return;
  session.commands++;
  const u = data.users[key] || (data.users[key] = { n: 0 });
  u.n++;
  u.last = Date.now();
  if (phone) u.phone = phone;
  if (name) u.name = String(name).slice(0, 40);
  if (cmd) data.cmds[cmd] = (data.cmds[cmd] || 0) + 1;
  scheduleSave();
}

function label(key, u) {
  if (u.phone) return `+${u.phone}`;
  return `@${u.name || `usuario${key.slice(-4)}`}`;
}

function topUsers(limit) {
  return Object.entries(data.users)
    .sort((a, b) => b[1].n - a[1].n)
    .slice(0, limit)
    .map(([key, u]) => ({ label: label(key, u), count: u.n }));
}

function topCommands(limit) {
  return Object.entries(data.cmds).sort((a, b) => b[1] - a[1]).slice(0, limit).map(([cmd, count]) => ({ cmd, count }));
}

function totals() {
  const people = Object.keys(data.users).length;
  const commands = Object.values(data.users).reduce((s, u) => s + u.n, 0);
  return { people, commands, since: data.since };
}

module.exports = { record, topUsers, topCommands, totals, session };
