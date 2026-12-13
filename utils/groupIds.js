'use strict';

// ID fijo de 4 dígitos para cada grupo (0001, 0002...). Se guarda en config/groupIds.json
// y no cambia aunque cambie el nombre del grupo. Un ID nunca se reutiliza.

const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'config', 'groupIds.json');
let data = { next: 1, ids: {} };
try {
  const d = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  if (d && typeof d.ids === 'object') data = { next: Number(d.next) || 1, ids: d.ids };
} catch {}

function save() {
  try {
    fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(data, null, 2));
    fs.renameSync(`${FILE}.tmp`, FILE);
  } catch {}
}

/** Da ID a los grupos que no tengan (en orden alfabético) y devuelve [{ id, jid, name, size }]. */
function assign(groups) {
  let changed = false;
  const sorted = [...groups].sort((a, b) => String(a.subject || '').localeCompare(String(b.subject || ''), 'es', { sensitivity: 'base' }));
  for (const g of sorted) {
    if (data.ids[g.id]) continue;
    data.ids[g.id] = String(data.next++).padStart(4, '0');
    changed = true;
  }
  if (changed) save();
  return sorted
    .map((g) => ({ id: data.ids[g.id], jid: g.id, name: g.subject || 'Sin nombre', size: g.participants?.length ?? g.size ?? 0 }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

module.exports = { assign };
