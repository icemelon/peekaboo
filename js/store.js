// Persistence on the device (localStorage). Each account's data is kept under
// its own key and synced with the server (see sync.js / remote.js); the "meta"
// entry remembers which accounts this login can open and which one is in use.
import { normalizeData } from "./core.js";
import { emptyOutbox } from "./sync.js";

const META_KEY = "peekaboo-meta";
const ACCOUNT_PREFIX = "peekaboo-account-";
// Data from before accounts existed; uploaded into the first account opened here.
const LEGACY_KEYS = ["peekaboo-v1", "hanzi-flashcards-v1"];

export const DEFAULT_SETTINGS = {
  smartLength: 20, // cards per smart round (the app's slider: 5–100); 0 = endless (older versions)
  font: "kai", // Chinese font: kai | song | hei
  grid: true, // draw the 田字格 practice grid behind Chinese characters
  splitChinese: true, // import: Chinese words become one card per character
  backEn: true, // the flipped card shows the English explanation
  backZh: true, // … the Chinese meaning
  backExample: true, // … the example sentence
  autoSpeak: false, // say English words aloud when their card appears in a round
};

export function cleanSettings(raw) {
  const settings = { ...DEFAULT_SETTINGS, ...(raw || {}) };
  if (typeof raw?.splitWords === "boolean") settings.splitChinese = raw.splitWords;
  delete settings.splitWords;
  if (typeof raw?.sessionSize === "number" && raw?.smartLength == null) {
    settings.smartLength = raw.sessionSize <= 10 ? 10 : 20;
  }
  delete settings.sessionSize;
  settings.smartLength = cleanLength(settings.smartLength, 20, { allowEndless: true });
  delete settings.smartCustom; // from the short-lived 20 · Custom · Endless picker
  for (const k of ["backEn", "backZh", "backExample"]) settings[k] = settings[k] !== false;
  settings.autoSpeak = settings.autoSpeak === true;
  return settings;
}

export const MAX_ROUND = 200;

/** A round length: whole number 1–MAX_ROUND (or 0 = endless when allowed); anything else → fallback. */
export function cleanLength(value, fallback, { allowEndless = false } = {}) {
  const n = Number(value);
  if (allowEndless && n === 0) return 0;
  return Number.isInteger(n) && n >= 1 && n <= MAX_ROUND ? n : fallback;
}

function read(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch (err) {
    console.error("Could not read", key, err);
    return null;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (err) {
    console.error("Could not save", key, err);
    return false;
  }
}

// ---------- meta: { email, accounts: [{ id, name, role }], currentAccountId } ----------

export function loadMeta() {
  const m = read(META_KEY) || {};
  return { email: m.email || null, accounts: Array.isArray(m.accounts) ? m.accounts : [], currentAccountId: m.currentAccountId || null };
}
export const saveMeta = (meta) => write(META_KEY, meta);

// ---------- one account's data ----------

/** The saved state of an account (empty if this device has never opened it). */
export function loadAccount(account) {
  const data = read(ACCOUNT_PREFIX + account.id) || {};
  return {
    ...normalizeData(data, { allowEmpty: true }),
    account: { id: account.id, name: data.account?.name ?? account.name, updatedAt: data.account?.updatedAt ?? 0 },
    settings: cleanSettings(data.settings),
    outbox: data.outbox ? { ...emptyOutbox(), ...data.outbox } : emptyOutbox(),
    cursor: data.cursor || null,
    lastSyncedAt: data.lastSyncedAt || null,
  };
}
export const saveAccount = (state) => write(ACCOUNT_PREFIX + state.account.id, state);

// ---------- data from before accounts ----------

/** { lists, cards, settings } saved before accounts existed, or null if there are no cards. */
export function loadLegacy() {
  for (const key of LEGACY_KEYS) {
    const data = read(key);
    if (data && Array.isArray(data.cards) && data.cards.length) {
      const d = normalizeData(data);
      return { lists: d.lists, cards: d.cards, settings: cleanSettings(data.settings) };
    }
  }
  return null;
}
export function clearLegacy() {
  for (const key of LEGACY_KEYS) localStorage.removeItem(key);
}

/** Signing out: forget every account's data on this device. */
export function clearAccounts() {
  const keys = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k === META_KEY || k.startsWith(ACCOUNT_PREFIX)) keys.push(k);
  }
  keys.forEach((k) => localStorage.removeItem(k));
}

/** Ask the browser not to evict our data under storage pressure. */
export async function requestPersistence() {
  try {
    if (navigator.storage?.persist && !(await navigator.storage.persisted())) {
      await navigator.storage.persist();
    }
  } catch {
    /* not supported — fine */
  }
}
