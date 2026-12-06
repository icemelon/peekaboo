import { test } from "node:test";
import assert from "node:assert/strict";
import { addItems, newList, recordResult, isUuid, resetStats } from "../js/core.js";
import {
  emptyOutbox,
  enqueue,
  markSent,
  outboxSize,
  setRow,
  cardRow,
  reviewRow,
  applyRemote,
  newestSynced,
  synthesizeReviews,
  adoptLists,
} from "../js/sync.js";

const ACC = "11111111-1111-4111-8111-111111111111";
const T = (s) => new Date(Date.UTC(2026, 11, 1, 0, 0, s)).toISOString();

function baseState(extra = {}) {
  return {
    account: { id: ACC, name: "Mia", updatedAt: 0 },
    lists: [],
    cards: [],
    selectedListIds: [],
    sessions: {},
    settings: { font: "kai" },
    outbox: emptyOutbox(),
    cursor: null,
    ...extra,
  };
}

/** What the server's card_stats view would return for these answer rows. */
function serverStats(rows, cardId) {
  const mine = rows.filter((r) => r.card_id === cardId).sort((a, b) => Date.parse(b.reviewed_at) - Date.parse(a.reviewed_at));
  if (!mine.length) return null;
  return {
    card_id: cardId,
    seen: mine.length,
    correct: mine.filter((r) => r.ok).length,
    last_seen: mine[0].reviewed_at,
    recent: mine.slice(0, 20).map((r) => r.ok),
  };
}

test("enqueue keeps the latest row per set/card; markSent keeps what was queued meanwhile", () => {
  let o = enqueue(emptyOutbox(), { sets: [{ id: "s", updated_at: T(1) }], reviews: [{ id: "r1" }], account: true });
  const sending = o;
  o = enqueue(o, { sets: [{ id: "s", updated_at: T(2) }], reviews: [{ id: "r2" }] });
  assert.equal(o.sets.s.updated_at, T(2));
  assert.equal(outboxSize(o), 4);
  const left = markSent(o, sending);
  assert.deepEqual(Object.keys(left.sets), ["s"], "newer edit of the same set is still unsent");
  assert.deepEqual(left.reviews.map((r) => r.id), ["r2"]);
  assert.equal(left.account, false);
});

test("applyRemote adds sets and cards in order and picks a selection", () => {
  const s = applyRemote(baseState(), {
    sets: [
      { id: "B", name: "English", created_at: T(2), updated_at: T(2), deleted_at: null },
      { id: "A", name: "Chinese", created_at: T(1), updated_at: T(1), deleted_at: null },
    ],
    cards: [
      { id: "c2", set_id: "A", text: "小", added_at: T(4), updated_at: T(4), deleted_at: null, progress_reset_at: null },
      { id: "c1", set_id: "A", text: "大", added_at: T(3), updated_at: T(3), deleted_at: null, progress_reset_at: null },
      { id: "c3", set_id: "B", text: "cat", added_at: T(5), updated_at: T(5), deleted_at: null, progress_reset_at: null },
    ],
    statsFor: ["c1", "c2", "c3"],
    stats: [{ card_id: "c1", seen: 2, correct: 1, last_seen: T(9), recent: [true, false] }],
  });
  assert.deepEqual(s.lists.map((l) => l.name), ["Chinese", "English"]);
  assert.deepEqual(s.cards.map((c) => c.text), ["大", "小", "cat"]);
  const c1 = s.cards[0];
  assert.deepEqual([c1.seen, c1.correct, c1.history, c1.lastSeen], [2, 1, [0, 1], Date.parse(T(9))]);
  assert.equal(s.cards[1].seen, 0);
  assert.deepEqual(s.selectedListIds, ["A"]);
});

test("latest edit wins; an unsent newer local edit is kept", () => {
  const list = { ...newList("Old", Date.parse(T(5))), id: "A" };
  let s = baseState({ lists: [list], selectedListIds: ["A"] });
  // older remote rename is ignored
  s = applyRemote(s, { sets: [{ id: "A", name: "Stale", created_at: T(5), updated_at: T(4), deleted_at: null }] });
  assert.equal(s.lists[0].name, "Old");
  // newer remote rename applies
  s = applyRemote(s, { sets: [{ id: "A", name: "New", created_at: T(5), updated_at: T(6), deleted_at: null }] });
  assert.equal(s.lists[0].name, "New");
  // an unsent local rename that is newer than the remote one wins
  s = { ...s, lists: [{ ...s.lists[0], name: "Mine", updatedAt: Date.parse(T(8)) }] };
  s.outbox = enqueue(s.outbox, { sets: [setRow(s.lists[0], ACC)] });
  s = applyRemote(s, { sets: [{ id: "A", name: "Theirs", created_at: T(5), updated_at: T(7), deleted_at: null }] });
  assert.equal(s.lists[0].name, "Mine");
});

test("deletions from another device remove sets (with their cards), cards and stale sessions", () => {
  let s = applyRemote(baseState(), {
    sets: [
      { id: "A", name: "a", created_at: T(1), updated_at: T(1), deleted_at: null },
      { id: "B", name: "b", created_at: T(2), updated_at: T(2), deleted_at: null },
    ],
    cards: [
      { id: "c1", set_id: "A", text: "x", added_at: T(3), updated_at: T(3), deleted_at: null },
      { id: "c2", set_id: "B", text: "y", added_at: T(3), updated_at: T(3), deleted_at: null },
      { id: "c3", set_id: "B", text: "z", added_at: T(4), updated_at: T(4), deleted_at: null },
    ],
  });
  s = { ...s, selectedListIds: ["A", "B"], sessions: { "A+B": { mode: "scan" }, B: { mode: "smart" } } };
  s = applyRemote(s, {
    sets: [{ id: "A", name: "a", created_at: T(1), updated_at: T(9), deleted_at: T(9) }],
    cards: [{ id: "c3", set_id: "B", text: "z", added_at: T(4), updated_at: T(9), deleted_at: T(9) }],
  });
  assert.deepEqual(s.lists.map((l) => l.id), ["B"]);
  assert.deepEqual(s.cards.map((c) => c.id), ["c2"]);
  assert.deepEqual(s.selectedListIds, ["B"]);
  assert.deepEqual(Object.keys(s.sessions), ["B"]);
});

test("unsent answers stay on top of the server's stats", () => {
  let s = applyRemote(baseState(), {
    sets: [{ id: "A", name: "a", created_at: T(1), updated_at: T(1), deleted_at: null }],
    cards: [{ id: "c1", set_id: "A", text: "x", added_at: T(2), updated_at: T(2), deleted_at: null }],
  });
  const pending = reviewRow({ cardId: "c1", ok: false, at: Date.parse(T(30)) }, ACC);
  s.outbox = enqueue(s.outbox, { reviews: [pending] });
  s = applyRemote(s, { statsFor: ["c1"], stats: [{ card_id: "c1", seen: 1, correct: 1, last_seen: T(20), recent: [true] }] });
  const c = s.cards[0];
  assert.deepEqual([c.seen, c.correct, c.history, c.lastSeen], [2, 1, [1, 0], Date.parse(T(30))]);
});

test("account name and settings come from the server unless a local change is unsent", () => {
  let s = applyRemote(baseState(), { account: { id: ACC, name: "Mia Li", settings: { font: "song", smartLength: 10 }, updated_at: T(5) } });
  assert.equal(s.account.name, "Mia Li");
  assert.equal(s.settings.font, "song");
  s.outbox = enqueue(s.outbox, { account: true });
  s = applyRemote(s, { account: { id: ACC, name: "X", settings: { font: "hei" }, updated_at: T(6) } });
  assert.equal(s.settings.font, "song");
});

test("newestSynced picks the newest server time", () => {
  assert.equal(newestSynced(null, [{ synced_at: T(3) }], [{ synced_at: T(7) }, { synced_at: T(5) }]), T(7));
  assert.equal(newestSynced(T(9), [{ synced_at: T(3) }]), T(9));
  assert.equal(newestSynced(null, []), null);
});

test("synthesized answers reproduce a card's stats exactly", () => {
  let card = addItems([], ["大"], "L").cards[0];
  const results = [1, 1, 0, 1, 0, 0, 1, 1, 1, 1, 1, 0, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 1, 0, 1]; // 25 answers
  results.forEach((ok, i) => (card = recordResult(card, !!ok, 1_000_000 + i * 60_000)));
  const rows = synthesizeReviews(card, ACC);
  assert.equal(rows.length, 25);
  const st = serverStats(rows, card.id);
  assert.equal(st.seen, card.seen);
  assert.equal(st.correct, card.correct);
  assert.deepEqual(st.recent.slice().reverse().map((b) => (b ? 1 : 0)), card.history);
  assert.equal(Date.parse(st.last_seen), card.lastSeen);
  assert.ok(rows.every((r) => isUuid(r.id) && r.account_id === ACC));
});

test("adoptLists gives old ids new UUIDs, keeps progress, and queues everything", () => {
  const old = {
    lists: [{ id: "deck-1", name: "Week 1", createdAt: 5 }],
    cards: [
      { ...recordResult(addItems([], ["大"], "deck-1").cards[0], true, 50), id: "x1" },
      { ...addItems([], ["小"], "deck-1").cards[0], id: "x2" },
    ],
  };
  const s = adoptLists(baseState(), old);
  assert.equal(s.lists.length, 1);
  assert.ok(isUuid(s.lists[0].id));
  assert.ok(s.cards.every((c) => isUuid(c.id) && c.listId === s.lists[0].id));
  assert.equal(s.cards[0].seen, 1);
  assert.equal(Object.keys(s.outbox.sets).length, 1);
  assert.equal(Object.keys(s.outbox.cards).length, 2);
  assert.equal(s.outbox.reviews.length, 1);
  assert.deepEqual(s.selectedListIds, [s.lists[0].id]);
});

test("card rows carry progress resets; a reset clears stats until new answers", () => {
  let card = recordResult(addItems([], ["大"], "L").cards[0], true, 100);
  card = resetStats(card, 200);
  const row = cardRow(card, ACC);
  assert.equal(row.progress_reset_at, new Date(200).toISOString());
  assert.equal(card.seen, 0);
});

test("the back of a card syncs both ways", () => {
  let card = addItems([], ["apple"], "L").cards[0];
  card = { ...card, back: { en: "A round fruit.", zh: "苹果", example: "I eat an apple.", source: "claude" } };
  assert.deepEqual(cardRow(card, ACC).back, card.back);
  let s = applyRemote(baseState(), {
    sets: [{ id: "L", name: "a", created_at: T(1), updated_at: T(1), deleted_at: null }],
    cards: [{ id: "c1", set_id: "L", text: "dog", added_at: T(2), updated_at: T(2), deleted_at: null,
      back: { en: "A pet that barks.", zh: "狗", example: "My dog runs.", junk: 1 } }],
  });
  assert.deepEqual(s.cards[0].back, { senses: [{ pos: "", en: "A pet that barks.", zh: "狗" }], en: "A pet that barks.", zh: "狗", example: "My dog runs." });
  s = applyRemote(s, { cards: [{ id: "c1", set_id: "L", text: "dog", added_at: T(2), updated_at: T(3), deleted_at: null, back: null }] });
  assert.equal(s.cards[0].back, null);
});
