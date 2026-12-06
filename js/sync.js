// Sync logic, no network: local ↔ server row shapes, the outbox of changes not
// yet sent, and merging what the server sends back into the local state.
//
// Local account state = { account, lists, cards, selectedListIds, sessions,
//                         settings, outbox, cursor }
//  - outbox: { sets: {id: row}, cards: {id: row}, reviews: [row], account: bool }
//    Latest row per set/card (an edit or a deletion), every answer, and whether
//    the account's name/settings changed.
//  - cursor: the server's synced_at of the newest row this device has seen.
import { newId, isUuid, recordResult, HISTORY_MAX, cleanBack } from "./core.js";

const iso = (t) => (t == null ? null : new Date(t).toISOString());
const ms = (s) => (s == null ? null : Date.parse(s));

export function emptyOutbox() {
  return { sets: {}, cards: {}, reviews: [], account: false };
}

export function outboxSize(o) {
  return Object.keys(o.sets).length + Object.keys(o.cards).length + o.reviews.length + (o.account ? 1 : 0);
}

// ---------- local → server rows ----------

export function setRow(list, accountId, deletedAt = null) {
  return {
    id: list.id,
    account_id: accountId,
    name: list.name,
    created_at: iso(list.createdAt),
    updated_at: iso(list.updatedAt),
    deleted_at: iso(deletedAt),
  };
}

export function cardRow(card, accountId, deletedAt = null) {
  return {
    id: card.id,
    account_id: accountId,
    set_id: card.listId,
    text: card.text,
    added_at: iso(card.addedAt),
    progress_reset_at: iso(card.progressResetAt),
    back: card.back ?? null,
    updated_at: iso(card.updatedAt),
    deleted_at: iso(deletedAt),
  };
}

export function reviewRow({ cardId, ok, at }, accountId) {
  return { id: newId(), account_id: accountId, card_id: cardId, ok, reviewed_at: iso(at) };
}

/** Add changes to the outbox (a newer row for the same set/card replaces the older one). */
export function enqueue(outbox, { sets = [], cards = [], reviews = [], account = false }) {
  const next = {
    sets: { ...outbox.sets },
    cards: { ...outbox.cards },
    reviews: [...outbox.reviews, ...reviews],
    account: outbox.account || account,
  };
  for (const r of sets) next.sets[r.id] = r;
  for (const r of cards) next.cards[r.id] = r;
  return next;
}

/** Remove what was sent from the outbox (things queued while sending stay). */
export function markSent(outbox, sent) {
  const next = { sets: { ...outbox.sets }, cards: { ...outbox.cards }, reviews: [], account: outbox.account };
  for (const [id, r] of Object.entries(sent.sets)) if (next.sets[id] === r) delete next.sets[id];
  for (const [id, r] of Object.entries(sent.cards)) if (next.cards[id] === r) delete next.cards[id];
  const sentIds = new Set(sent.reviews.map((r) => r.id));
  next.reviews = outbox.reviews.filter((r) => !sentIds.has(r.id));
  if (sent.account) next.account = false;
  return next;
}

// ---------- server → local ----------

function statsFromServer(card, st) {
  if (!st) return { ...card, seen: 0, correct: 0, history: [], lastSeen: null };
  return {
    ...card,
    seen: st.seen,
    correct: st.correct,
    lastSeen: ms(st.last_seen),
    history: (st.recent || []).slice().reverse().map((b) => (b ? 1 : 0)).slice(-HISTORY_MAX),
  };
}

/**
 * Merge a pull into the local state.
 *  sets / cards: changed rows (latest edit wins; a newer unsent local edit is kept).
 *  stats: card_stats rows for the ids in statsFor (an id with no row = no answers).
 *  account: the account row (name + settings), unless a local change is unsent.
 * Answers still in the outbox are re-applied on top of the server's stats.
 */
export function applyRemote(state, { sets = [], cards = [], stats = [], statsFor = [], account = null }) {
  const out = state.outbox;
  let lists = [...state.lists];
  let all = [...state.cards];

  for (const r of sets) {
    const pending = out.sets[r.id];
    if (pending && ms(pending.updated_at) > ms(r.updated_at)) continue;
    const i = lists.findIndex((l) => l.id === r.id);
    if (r.deleted_at) {
      if (i >= 0) lists.splice(i, 1);
      all = all.filter((c) => c.listId !== r.id);
      continue;
    }
    const remote = { id: r.id, name: r.name, createdAt: ms(r.created_at), updatedAt: ms(r.updated_at) };
    if (i < 0) lists.push(remote);
    else if (remote.updatedAt >= lists[i].updatedAt) lists[i] = { ...lists[i], ...remote };
  }
  const listIds = new Set(lists.map((l) => l.id));

  for (const r of cards) {
    const pending = out.cards[r.id];
    if (pending && ms(pending.updated_at) > ms(r.updated_at)) continue;
    const i = all.findIndex((c) => c.id === r.id);
    if (r.deleted_at || !listIds.has(r.set_id)) {
      if (i >= 0) all.splice(i, 1);
      continue;
    }
    const fields = {
      id: r.id,
      listId: r.set_id,
      text: r.text,
      addedAt: ms(r.added_at),
      updatedAt: ms(r.updated_at),
      progressResetAt: ms(r.progress_reset_at),
      back: cleanBack(r.back),
    };
    if (i < 0) all.push({ ...fields, seen: 0, correct: 0, history: [], lastSeen: null });
    else if (fields.updatedAt >= all[i].updatedAt) all[i] = { ...all[i], ...fields };
  }

  if (statsFor.length) {
    const byId = new Map(stats.map((s) => [s.card_id, s]));
    const refresh = new Set(statsFor);
    const pendingByCard = new Map();
    for (const rv of out.reviews) {
      if (!pendingByCard.has(rv.card_id)) pendingByCard.set(rv.card_id, []);
      pendingByCard.get(rv.card_id).push(rv);
    }
    all = all.map((c) => {
      if (!refresh.has(c.id)) return c;
      let next = statsFromServer(c, byId.get(c.id));
      const pending = (pendingByCard.get(c.id) || []).slice().sort((a, b) => ms(a.reviewed_at) - ms(b.reviewed_at));
      for (const rv of pending) {
        if (c.progressResetAt != null && ms(rv.reviewed_at) <= c.progressResetAt) continue;
        next = recordResult(next, rv.ok, ms(rv.reviewed_at));
      }
      return next;
    });
  }

  lists.sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
  all.sort((a, b) => a.addedAt - b.addedAt || (a.id < b.id ? -1 : 1));

  let next = { ...state, lists, cards: all };
  if (account && !out.account && ms(account.updated_at) >= (state.account?.updatedAt ?? 0)) {
    next.account = { ...state.account, id: account.id, name: account.name, updatedAt: ms(account.updated_at) };
    next.settings = { ...state.settings, ...(account.settings || {}) };
  }
  // Keep the study selection and saved sessions pointing at sets that still exist.
  const ids = new Set(lists.map((l) => l.id));
  let selected = (state.selectedListIds || []).filter((id) => ids.has(id));
  if (!selected.length && lists.length) selected = [lists[0].id];
  const sessions = {};
  for (const [key, s] of Object.entries(state.sessions || {})) {
    if (key.split("+").every((id) => ids.has(id))) sessions[key] = s;
  }
  return { ...next, selectedListIds: selected, sessions };
}

/** Newest server timestamp among pulled rows (the next pull starts there). */
export function newestSynced(cursor, ...groups) {
  let best = cursor ? ms(cursor) : null;
  let bestIso = cursor || null;
  for (const rows of groups) {
    for (const r of rows) {
      const t = ms(r.synced_at);
      if (t != null && (best == null || t > best)) {
        best = t;
        bestIso = r.synced_at;
      }
    }
  }
  return bestIso;
}

// ---------- bringing in cards made outside this account ----------

/**
 * Answer rows that reproduce a card's stats (count, right answers, last 20 in
 * order, last seen) — used when cards from before accounts, or from a backup,
 * are added to an account.
 */
export function synthesizeReviews(card, accountId) {
  const n = card.seen || 0;
  if (!n) return [];
  const h = (card.history || []).slice(-Math.min(n, HISTORY_MAX));
  const t = card.lastSeen ?? card.addedAt ?? Date.now();
  const older = Math.max(0, n - h.length);
  const olderCorrect = Math.min(older, Math.max(0, (card.correct || 0) - h.reduce((a, b) => a + b, 0)));
  const rows = [];
  for (let i = 0; i < older; i++) {
    rows.push(reviewRow({ cardId: card.id, ok: i < olderCorrect, at: t - (n - i) * 1000 }, accountId));
  }
  h.forEach((ok, j) => rows.push(reviewRow({ cardId: card.id, ok: !!ok, at: t - (h.length - 1 - j) * 1000 }, accountId)));
  return rows;
}

/**
 * Add card sets from elsewhere (data from before accounts, or a backup) to an
 * account as new sets, with their progress, and queue everything for upload.
 * Ids that aren't UUIDs (or `freshIds`) get new ones.
 */
export function adoptLists(state, { lists = [], cards = [] }, { freshIds = false, now = Date.now() } = {}) {
  const accountId = state.account.id;
  const listId = new Map();
  for (const l of lists) listId.set(l.id, freshIds || !isUuid(l.id) || state.lists.some((x) => x.id === l.id) ? newId() : l.id);
  const newLists = lists.map((l) => ({
    id: listId.get(l.id),
    name: l.name,
    createdAt: l.createdAt || now,
    updatedAt: now,
  }));
  const newCards = cards
    .filter((c) => listId.has(c.listId))
    .map((c) => ({
      ...c,
      id: freshIds || !isUuid(c.id) || state.cards.some((x) => x.id === c.id) ? newId() : c.id,
      listId: listId.get(c.listId),
      addedAt: c.addedAt || now,
      updatedAt: now,
      progressResetAt: null,
    }));
  let outbox = enqueue(state.outbox, {
    sets: newLists.map((l) => setRow(l, accountId)),
    cards: newCards.map((c) => cardRow(c, accountId)),
    reviews: newCards.flatMap((c) => synthesizeReviews(c, accountId)),
  });
  const ids = newLists.map((l) => l.id);
  return {
    ...state,
    lists: [...state.lists, ...newLists],
    cards: [...state.cards, ...newCards],
    selectedListIds: state.selectedListIds?.length ? state.selectedListIds : ids.slice(0, 1),
    outbox,
  };
}
