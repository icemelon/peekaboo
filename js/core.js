// Pure logic: parsing, lists, card stats, smart scheduling, study sessions.
// No DOM, no storage — imported by the app and by the Node tests.

export const HISTORY_MAX = 20; // per-card results kept (1 = remembered, 0 = not)
export const RECENCY_DECAY = 0.8; // weight of each older result vs the one after it
export const MISS_GAP = 3; // a missed card comes back after this many other cards
export const MAX_REPEATS = 2; // extra appearances of a missed card per session
export const MAX_ITEM_LENGTH = 60; // longest card text accepted
const DAY_MS = 24 * 60 * 60 * 1000;

const HAN = /\p{Script=Han}/u;
const HAN_ONLY = /^\p{Script=Han}+$/u;
const HAN_AND_SPACES = /^[\p{Script=Han}\s]+$/u;
const ITEM_SEP = /[\r\n\t,，、;；|]+/u; // new line, comma, 、, semicolon, tab, |
const HAS_CONTENT = /[\p{L}\p{N}]/u;
const QUOTES = /^["'“‘]+|["'”’]+$/gu;

/** True if the text is only Chinese characters (shown on 田字格 squares). */
export function isChinese(text) {
  return HAN_ONLY.test(text);
}
export function hasChinese(text) {
  return HAN.test(text);
}

/**
 * Turn free text (a file or a typed line) into card texts, in order, no duplicates.
 *  - One card per line, or per item separated by commas / 、 / semicolons / tabs.
 *    Spaces inside an item are kept ("ice cream" is one card).
 *  - Chinese-only items are also split on spaces ("大 小 上" → 大, 小, 上).
 *  - splitChinese = true → Chinese words become one card per character (大小 → 大, 小).
 *  - Surrounding quotes (from CSV) are removed; items with no letters/digits are dropped.
 */
export function parseItems(text, { splitChinese = true } = {}) {
  if (!text) return [];
  const out = [];
  for (let raw of String(text).replace(/^﻿/, "").split(ITEM_SEP)) {
    raw = raw.trim().replace(QUOTES, "").trim();
    if (!raw || !HAS_CONTENT.test(raw)) continue;
    if (HAN_AND_SPACES.test(raw)) {
      for (const word of raw.split(/\s+/u)) {
        if (splitChinese) out.push(...word);
        else out.push(word);
      }
    } else {
      out.push(raw.replace(/\s+/gu, " ").slice(0, MAX_ITEM_LENGTH));
    }
  }
  return [...new Set(out)];
}

let idCounter = 0;
/** A random UUID (v4) — ids are created on the device and used as-is by the server. */
export function newId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const b = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export const isUuid = (s) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(s));

// updatedAt = last edit on any device (latest edit wins when syncing).
// progressResetAt = answers before this time no longer count (Reset progress).
export function newCard(text, listId, now = Date.now()) {
  return {
    id: newId(), listId, text, addedAt: now, updatedAt: now, progressResetAt: null,
    back: null, // { en, zh, example, source, updated_at } — the explanation shown when flipped
    seen: 0, correct: 0, history: [], lastSeen: null,
  };
}

export function newList(name, now = Date.now()) {
  return { id: newId(), name: cleanName(name), createdAt: now, updatedAt: now };
}

/** Card set names: trimmed, never empty, at most 100 characters (the server's limit). */
export function cleanName(name) {
  return String(name ?? "").trim().slice(0, 100) || "Untitled";
}

export const listCards = (cards, listId) => cards.filter((c) => c.listId === listId);

/**
 * Cards of several lists, in study order: list by list (in the order the lists
 * are shown), and within a list in the order the cards were added.
 */
export function cardsInLists(cards, lists, ids) {
  const wanted = new Set(ids);
  return lists.filter((l) => wanted.has(l.id)).flatMap((l) => listCards(cards, l.id));
}

/** Sessions are remembered per combination of lists studied together. */
export function selectionKey(ids) {
  return [...ids].sort().join("+");
}

/**
 * Append new items to the end of a list (original order is kept). `cards` is
 * every card in every list; duplicates are only checked within the list.
 */
export function addItems(cards, items, listId, now = Date.now()) {
  const existing = new Set(listCards(cards, listId).map((c) => c.text));
  const added = [];
  const duplicates = [];
  for (const text of items) {
    if (existing.has(text)) duplicates.push(text);
    else {
      existing.add(text);
      added.push(text);
    }
  }
  return {
    cards: [...cards, ...added.map((t, i) => newCard(t, listId, now + i))], // +i keeps the order after syncing
    added,
    duplicates,
  };
}

export function recordResult(card, ok, now = Date.now()) {
  return {
    ...card,
    seen: card.seen + 1,
    correct: card.correct + (ok ? 1 : 0),
    history: [...card.history, ok ? 1 : 0].slice(-HISTORY_MAX),
    lastSeen: now,
  };
}

export function resetStats(card, now = Date.now()) {
  return { ...card, seen: 0, correct: 0, history: [], lastSeen: null, progressResetAt: now, updatedAt: now };
}

/** Plain success rate for display: correct / seen, or null if never seen. */
export function successRate(card) {
  return card.seen ? card.correct / card.seen : null;
}

/**
 * Memory estimate in (0, 1). Recent answers count more than old ones, and a
 * 1-right/1-wrong prior keeps a single answer from swinging it to 0 or 1.
 * New card = 0.5; one miss ≈ 0.33; three right in a row ≈ 0.77.
 */
export function mastery(card) {
  let num = 1;
  let den = 2;
  let w = 1;
  for (let i = card.history.length - 1; i >= 0; i--) {
    num += w * card.history[i];
    den += w;
    w *= RECENCY_DECAY;
  }
  return num / den;
}

/** "new" | "weak" | "learning" | "strong" — drives the colour coding. */
export function level(card) {
  if (!card.seen) return "new";
  const m = mastery(card);
  if (m < 0.5) return "weak";
  if (m < 0.75) return "learning";
  return "strong";
}

/**
 * How much a card needs practice. Weak cards score high, new cards get a
 * boost, and well-known cards slowly climb back up as days pass without
 * seeing them, so they still come back for review now and then.
 */
export function priority(card, now = Date.now()) {
  const m = mastery(card);
  let p = 0.15 + 10 * (1 - m) ** 2;
  if (!card.seen) p += 2;
  if (card.lastSeen != null) {
    const days = Math.max(0, (now - card.lastSeen) / DAY_MS);
    p += Math.min(3, days * 0.25) * m;
  }
  return p;
}

/**
 * Pick `size` cards for a smart session: weighted random sampling without
 * replacement (weight = priority), so weak cards are picked far more often but
 * strong ones still appear sometimes. The picked cards are shown weakest first.
 */
export function buildSmartQueue(cards, size, { now = Date.now(), rng = Math.random } = {}) {
  const picked = cards
    .map((c) => {
      const w = priority(c, now);
      // Efraimidis–Spirakis: key = u^(1/w); compare logs to stay stable.
      return { id: c.id, w, key: Math.log(1 - rng()) / w };
    })
    .sort((a, b) => b.key - a.key)
    .slice(0, Math.max(0, size));
  picked.sort((a, b) => b.w - a.w);
  return picked.map((p) => p.id);
}

/**
 * Pick the next card for a smart round, live: weighted by priority, but a card
 * already got right in this round counts much less, cards shown many times in
 * the round count less, and the last few cards shown are skipped so the same
 * card never comes back-to-back.
 */
export function pickNext(pool, queue, results = {}, { now = Date.now(), rng = Math.random } = {}) {
  if (!pool.length) return null;
  const recentN = Math.min(RECENT_SKIP, pool.length - 1);
  const recent = new Set(queue.slice(queue.length - recentN).map((q) => q.id));
  const shown = {};
  for (const q of queue) shown[q.id] = (shown[q.id] || 0) + 1;
  const candidates = pool
    .filter((c) => !recent.has(c.id))
    .map((c) => ({ id: c.id, w: (priority(c, now) * (results[c.id] === true ? 0.3 : 1)) / (1 + (shown[c.id] || 0)) }));
  let r = rng() * candidates.reduce((sum, c) => sum + c.w, 0);
  for (const c of candidates) {
    r -= c.w;
    if (r <= 0) return c.id;
  }
  return candidates[candidates.length - 1].id;
}

// ---------- sessions ----------
// A session is a queue of { id, record, bonus } items.
//  - record: false → practice: never changes the card's stats.
//  - bonus: true  → a missed card shown again; not counted in "n / total".
// `results` keeps the first answer for each card; only that answer is recorded.

export const SMART_LENGTHS = [10, 20, 0]; // 0 = endless
export const RECENT_SKIP = 3; // a card is not picked again within this many turns

function baseSession(mode, queue, extra = {}, now = Date.now()) {
  return { mode, queue, pos: 0, results: {}, repeats: {}, total: queue.length, startedAt: now, ...extra };
}

export function createSession(mode, ids, { record = true, now = Date.now() } = {}) {
  return baseSession(mode, ids.map((id) => ({ id, record })), {}, now);
}

/**
 * A smart round over `pool` cards.
 *  length > 0 → that many turns: the neediest cards first (no repeats while
 *               there are enough cards); a small pool repeats its weakest cards.
 *  length 0   → endless: cards are picked one by one until finishSession().
 */
export function createSmartSession(pool, length, { now = Date.now(), rng = Math.random } = {}) {
  if (!length) {
    const queue = [];
    topUp(queue, pool, {}, ENDLESS_LOOKAHEAD, { now, rng });
    return baseSession("smart", queue, { endless: true, pool: pool.map((c) => c.id), total: null }, now);
  }
  const queue = buildSmartQueue(pool, length, { now, rng }).map((id) => ({ id, record: true }));
  while (queue.length < length && pool.length) {
    queue.push({ id: pickNext(pool, queue, {}, { now, rng }), record: true });
  }
  return baseSession("smart", queue, {}, now);
}

// Endless rounds keep a few cards queued ahead, so a missed card can be put
// back MISS_GAP cards later.
const ENDLESS_LOOKAHEAD = MISS_GAP + 2;
function topUp(queue, pool, results, wanted, opts) {
  while (queue.length < wanted && pool.length) queue.push({ id: pickNext(pool, queue, results, opts), record: true });
}

/** End a round early (endless rounds end this way). */
export function finishSession(session) {
  return { ...session, finished: true };
}

export function sessionDone(session) {
  return !!session.finished || session.pos >= session.queue.length;
}

/** Skip queue items whose card was deleted after the session started. */
export function skipMissing(session, cards) {
  const ids = new Set(cards.map((c) => c.id));
  let pos = session.pos;
  while (pos < session.queue.length && !ids.has(session.queue[pos].id)) pos++;
  return pos === session.pos ? session : { ...session, pos };
}

/** Progress for the counter: planned turns done (re-shown misses don't count), and the total (null if endless). */
export function progress(session) {
  let done = 0;
  for (let i = 0; i < Math.min(session.pos, session.queue.length); i++) if (!session.queue[i].bonus) done++;
  return { done, total: session.endless ? null : session.total };
}

/**
 * Mark the current card. Returns the new { session, cards }.
 * Smart and practice sessions bring a missed card back MISS_GAP cards later
 * (at most MAX_REPEATS times); the full scan keeps strict original order.
 */
export function answer(session, cards, ok, { now = Date.now(), rng = Math.random } = {}) {
  if (sessionDone(session)) return { session, cards };
  const item = session.queue[session.pos];
  const card = cards.find((c) => c.id === item.id);
  const first = !(item.id in session.results);

  let nextCards = cards;
  let recorded = null; // { cardId, ok, at } when this answer counts toward the card's stats
  if (card && item.record && first) {
    const updated = recordResult(card, ok, now);
    nextCards = cards.map((c) => (c.id === card.id ? updated : c));
    recorded = { cardId: card.id, ok, at: now };
  }
  const results = first ? { ...session.results, [item.id]: ok } : session.results;

  const queue = [...session.queue];
  if (session.endless) {
    const ids = new Set(session.pool);
    const pool = nextCards.filter((c) => ids.has(c.id));
    topUp(queue, pool, results, session.pos + 1 + ENDLESS_LOOKAHEAD, { now, rng });
  }
  const repeats = { ...session.repeats };
  // Already coming up soon anyway? Then don't add another copy (avoids back-to-back).
  const comingSoon = queue.slice(session.pos + 1, session.pos + 3 + MISS_GAP).some((q) => q.id === item.id);
  if (!ok && session.mode !== "scan" && !comingSoon && (repeats[item.id] || 0) < MAX_REPEATS) {
    repeats[item.id] = (repeats[item.id] || 0) + 1;
    const at = Math.min(session.pos + 1 + MISS_GAP, queue.length);
    queue.splice(at, 0, { id: item.id, record: false, bonus: true });
  }

  return {
    session: { ...session, queue, repeats, results, pos: session.pos + 1 },
    cards: nextCards,
    recorded,
  };
}

export function summarize(session) {
  const vals = Object.values(session.results);
  const known = vals.filter(Boolean).length;
  const missedIds = Object.entries(session.results)
    .filter(([, ok]) => !ok)
    .map(([id]) => id);
  return { answered: vals.length, known, missed: vals.length - known, missedIds };
}

// ---------- lists / saved data ----------

export const MAX_SENSES = 8; // stored meanings per card
export const SHOWN_SENSES = 3; // shown before "More meanings"

/**
 * The back of a card, or null: only the known fields, trimmed and capped.
 *   { senses: [{ pos, en, zh }] (up to MAX_SENSES), example, en, zh, source, checked, v, updated_at }
 * en / zh repeat the first sense, for app versions that show one meaning. Older backs
 * without senses are read as a single sense.
 */
export function cleanBack(back) {
  if (!back || typeof back !== "object") return null;
  const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  let senses = Array.isArray(back.senses)
    ? back.senses
        .map((s) => ({ pos: text(s?.pos, 30), en: text(s?.en, 300), zh: text(s?.zh, 200) }))
        .filter((s) => s.en || s.zh)
        .slice(0, MAX_SENSES)
    : null;
  if (!senses && (text(back.en, 300) || text(back.zh, 200))) senses = [{ pos: "", en: text(back.en, 300), zh: text(back.zh, 200) }];
  senses = senses || [];
  const out = { senses, en: senses[0]?.en || "", zh: senses[0]?.zh || "", example: text(back.example, 300) };
  // Empty is kept only as a "looked up, nothing found" marker, so the word isn't asked again.
  if (!senses.length && !out.example && back.checked !== true) return null;
  if (["dictionary", "claude", "manual"].includes(back.source)) out.source = back.source;
  if (back.checked === true) out.checked = true; // the English dictionary has been asked (found or not)
  if (Number.isInteger(back.v) && back.v > 0) out.v = back.v; // lookup format (see BACK_FORMAT)
  // Merriam-Webster's recording of the word, played from their server.
  if (typeof back.audio === "string" && /^https:\/\/media\.merriam-webster\.com\/audio\/prons\/[\w/.-]+\.mp3$/.test(back.audio)) {
    out.audio = back.audio;
  }
  if (typeof back.updated_at === "string") out.updated_at = back.updated_at;
  return out;
}

/**
 * Dictionary lookups are saved with this format; older ones are looked up again once.
 * 2: several meanings. 3: School Dictionary (was Elementary), up to 8 meanings. 4: audio.
 */
export const BACK_FORMAT = 4;

/** A back with something to show (not just a "nothing found" marker). */
export const hasBackText = (back) =>
  !!(back && (back.en || back.zh || back.example || (back.senses || []).some((x) => x.en || x.zh)));

/** The meanings on a back (older backs have one, without a part of speech). */
export const backSenses = (back) =>
  back?.senses?.length ? back.senses : back && (back.en || back.zh) ? [{ pos: "", en: back.en || "", zh: back.zh || "" }] : [];

/** English (or other non-Chinese) text with letters in it — the cards that get an explanation. */
export function isEnglishWord(text) {
  return /[A-Za-z]/.test(text) && !hasChinese(text);
}

function cleanCard(c, listId) {
  const addedAt = Number(c.addedAt) || Date.now();
  return {
    id: typeof c.id === "string" ? c.id : newId(),
    listId,
    text: c.text,
    addedAt,
    updatedAt: Number(c.updatedAt) || addedAt,
    progressResetAt: c.progressResetAt == null ? null : Number(c.progressResetAt),
    back: cleanBack(c.back),
    seen: Number(c.seen) || 0,
    correct: Number(c.correct) || 0,
    history: Array.isArray(c.history) ? c.history.map((h) => (h ? 1 : 0)).slice(-HISTORY_MAX) : [],
    lastSeen: c.lastSeen == null ? null : Number(c.lastSeen),
  };
}

/**
 * Bring saved data (current or older format) into shape: at least one list,
 * every card in an existing list, at least one list selected for study.
 *  - Data from before lists existed lands in one list called `defaultName`.
 *  - The short-lived "decks" format (decks / deckId / currentDeckId) is read too.
 * Sessions are kept per selection: { [selectionKey(ids)]: { scan, smart, practice } };
 * sessions that mention a list that no longer exists are dropped.
 */
export function normalizeData(data, { defaultName = "My cards", allowEmpty = false } = {}) {
  const rawLists = Array.isArray(data?.lists) ? data.lists : Array.isArray(data?.decks) ? data.decks : [];
  const lists = rawLists
    .filter((l) => l && typeof l.id === "string")
    .map((l) => {
      const createdAt = Number(l.createdAt) || Date.now();
      return { id: l.id, name: String(l.name || "Untitled"), createdAt, updatedAt: Number(l.updatedAt) || createdAt };
    });
  if (!lists.length && !allowEmpty) lists.push(newList(defaultName));
  const listIds = new Set(lists.map((l) => l.id));
  const cards = (Array.isArray(data?.cards) ? data.cards : [])
    .filter((c) => c && typeof c.text === "string" && c.text)
    .map((c) => {
      const id = c.listId ?? c.deckId;
      return listIds.has(id) ? cleanCard(c, id) : lists.length ? cleanCard(c, lists[0].id) : null;
    })
    .filter(Boolean);
  const wanted = Array.isArray(data?.selectedListIds) ? data.selectedListIds : [data?.currentDeckId];
  let selectedListIds = lists.map((l) => l.id).filter((id) => wanted.includes(id));
  if (!selectedListIds.length && lists.length) selectedListIds = [lists[0].id];
  const sessions = {};
  for (const [key, s] of Object.entries(data?.sessions || {})) {
    if (s && typeof s === "object" && key.split("+").every((id) => listIds.has(id))) sessions[key] = s;
  }
  return { lists, cards, selectedListIds, sessions };
}

// ---------- backup ----------

export const BACKUP_APP = "peekaboo";
const OLD_BACKUP_APPS = ["hanzi-flashcards"];

export function exportData({ lists, cards, settings }) {
  return JSON.stringify(
    { app: BACKUP_APP, version: 3, exportedAt: new Date().toISOString(), lists, cards, settings },
    null,
    2,
  );
}

/** Validate a backup file. Throws with a readable message if it is not one. */
export function parseBackup(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("This file is not a backup (not JSON).");
  }
  const appOk = data?.app === BACKUP_APP || OLD_BACKUP_APPS.includes(data?.app);
  if (!appOk || !Array.isArray(data.cards)) {
    throw new Error("This file is not a Peekaboo backup.");
  }
  const { lists, cards } = normalizeData({ lists: data.lists, decks: data.decks, cards: data.cards });
  return { lists, cards, settings: data.settings || {} };
}
