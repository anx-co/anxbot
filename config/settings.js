const fs = require('fs');
const path = require('path');

const SETTINGS_FILE = path.join(__dirname, 'settings.json');
const STICKER_SECONDS = { min: 5, max: 30, owner: 20, member: 12 };
const DEFAULTS = {
  groups: true, private: true, rateLimit: false, allowedGroups: [], disabledGroups: [], packName: null, packAuthor: null,
  stickerSeconds: STICKER_SECONDS.owner, longForAll: false,
};

function load() {
  try {
    const data = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    const merged = { ...DEFAULTS, ...(data && typeof data === 'object' ? data : {}) };
    if (!Array.isArray(merged.allowedGroups)) merged.allowedGroups = [];
    if (!Array.isArray(merged.disabledGroups)) merged.disabledGroups = [];
    return merged;
  } catch {
    return { ...DEFAULTS, allowedGroups: [], disabledGroups: [] };
  }
}

const settings = load();

function save() {
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2));
}

function getSetting(name) {
  return settings[name];
}

function setSetting(name, value) {
  settings[name] = value;
  save();
}

function allowGroup(id) {
  if (settings.allowedGroups.includes(id)) return false;
  settings.allowedGroups.push(id);
  save();
  return true;
}

function removeGroup(id) {
  const i = settings.allowedGroups.indexOf(id);
  if (i < 0) return false;
  settings.allowedGroups.splice(i, 1);
  save();
  return true;
}

/** #actividad-on / #actividad-off: el dueño decide en qué grupos trabaja el bot. */
function isGroupActive(chatId) {
  return !settings.disabledGroups.includes(chatId);
}

function setGroupActive(chatId, active) {
  const i = settings.disabledGroups.indexOf(chatId);
  if (active && i >= 0) settings.disabledGroups.splice(i, 1);
  else if (!active && i < 0) settings.disabledGroups.push(chatId);
  else return false;
  save();
  return true;
}

function setAllGroupsActive(active, chatIds) {
  settings.disabledGroups = active ? [] : [...new Set([...settings.disabledGroups, ...chatIds])];
  save();
}

function isChatAllowed(isGroup, chatId) {
  if (!isGroup) return settings.private !== false;
  if (settings.groups === false) return false;
  if (!isGroupActive(chatId)) return false;
  return !settings.allowedGroups.length || settings.allowedGroups.includes(chatId);
}

function ownerStickerSeconds() {
  const n = Number(settings.stickerSeconds);
  return Number.isInteger(n) && n >= STICKER_SECONDS.min && n <= STICKER_SECONDS.max ? n : STICKER_SECONDS.owner;
}

function stickerSeconds(owner) {
  const own = ownerStickerSeconds();
  if (owner || settings.longForAll === true) return own;
  return Math.min(own, STICKER_SECONDS.member);
}

module.exports = {
  getSetting, setSetting, allowGroup, removeGroup, isChatAllowed, isGroupActive, setGroupActive, setAllGroupsActive, STICKER_SECONDS, stickerSeconds,
};
