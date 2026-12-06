import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseItems,
  addItems,
  isChinese,
  isEnglishWord,
  cleanBack,
  normalizeData,
  listCards,
  cardsInLists,
  selectionKey,
  recordResult,
  mastery,
  level,
  priority,
  buildSmartQueue,
  createSession,
  answer,
  sessionDone,
  summarize,
  skipMissing,
  newCard,
  exportData,
  parseBackup,
  MISS_GAP,
  MAX_REPEATS,
  createSmartSession,
  finishSession,
  progress,
} from "../js/core.js";

const DAY = 24 * 60 * 60 * 1000;

// Deterministic RNG (mulberry32) so sampling tests are repeatable.
function rng(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function withHistory(text, history, lastSeen = 0) {
  const c = newCard(text, "d", 0);
  return {
    ...c,
    history,
    seen: history.length,
    correct: history.filter(Boolean).length,
    lastSeen: history.length ? lastSeen : null,
  };
}

test("parse: Chinese — one card per character, any separators, deduped, order kept", () => {
  const text = "﻿大 小,上、下\n人口\r\n大\n山水";
  assert.deepEqual(parseItems(text), ["大", "小", "上", "下", "人", "口", "山", "水"]);
});

test("parse: Chinese words kept together when splitChinese is off", () => {
  assert.deepEqual(parseItems("大小, 上下 人\n大小", { splitChinese: false }), ["大小", "上下", "人"]);
});

test("parse: English and other text — one card per line or comma item, spaces kept", () => {
  const text = 'cat, dog\nice   cream\n"apple";banana\n  sun  \n...\n7 + 5\ncat';
  assert.deepEqual(parseItems(text), ["cat", "dog", "ice cream", "apple", "banana", "sun", "7 + 5"]);
});

test("parse: mixed lines and Chinese split only applies to Chinese-only items", () => {
  assert.deepEqual(parseItems("大 big\nhello\n你好"), ["大 big", "hello", "你", "好"]);
  assert.deepEqual(parseItems("Hello World", { splitChinese: true }), ["Hello World"]);
});

test("parse: empty input and very long items", () => {
  assert.deepEqual(parseItems(""), []);
  assert.deepEqual(parseItems(" , ,\n"), []);
  assert.equal(parseItems("x".repeat(200))[0].length, 60);
});

test("isChinese", () => {
  assert.ok(isChinese("大小"));
  assert.ok(!isChinese("cat"));
  assert.ok(!isChinese("大 小"));
});

test("addItems appends to one list and dedupes within that list only", () => {
  const first = addItems([], ["大", "小"], "A");
  const second = addItems(first.cards, ["小", "上"], "A");
  assert.deepEqual(listCards(second.cards, "A").map((c) => c.text), ["大", "小", "上"]);
  assert.deepEqual(second.added, ["上"]);
  assert.deepEqual(second.duplicates, ["小"]);
  const other = addItems(second.cards, ["小"], "B");
  assert.deepEqual(other.added, ["小"], "same text is allowed in another list");
  assert.deepEqual(listCards(other.cards, "B").map((c) => c.text), ["小"]);
});

test("cardsInLists: list by list in list order, then card order; ignores unselected", () => {
  const lists = [{ id: "A" }, { id: "B" }, { id: "C" }];
  let cards = addItems([], ["cat"], "B").cards;
  cards = addItems(cards, ["大"], "A").cards;
  cards = addItems(cards, ["dog"], "B").cards;
  cards = addItems(cards, ["小"], "A").cards;
  cards = addItems(cards, ["7 + 5"], "C").cards;
  assert.deepEqual(cardsInLists(cards, lists, ["B", "A"]).map((c) => c.text), ["大", "小", "cat", "dog"]);
  assert.deepEqual(cardsInLists(cards, lists, ["C"]).map((c) => c.text), ["7 + 5"]);
});

test("selectionKey ignores order", () => {
  assert.equal(selectionKey(["b", "a"]), selectionKey(["a", "b"]));
  assert.equal(selectionKey(["a"]), "a");
});

test("normalizeData: data from before lists moves into one default list", () => {
  const old = {
    cards: [{ id: "x", text: "大", seen: 2, correct: 1, history: [1, 0], lastSeen: 5, addedAt: 1 }],
    sessions: { scan: { pos: 0 } },
  };
  const d = normalizeData(old, { defaultName: "My cards" });
  assert.equal(d.lists.length, 1);
  assert.equal(d.lists[0].name, "My cards");
  assert.equal(d.cards[0].listId, d.lists[0].id);
  assert.equal(d.cards[0].seen, 2);
  assert.deepEqual(d.selectedListIds, [d.lists[0].id]);
  assert.deepEqual(d.sessions, {}, "old-format sessions are dropped");
});

test("normalizeData: reads the decks format (decks, deckId, currentDeckId)", () => {
  const d = normalizeData({
    decks: [{ id: "A", name: "Chinese" }, { id: "B", name: "English" }],
    cards: [{ id: "1", deckId: "B", text: "cat" }, { id: "2", deckId: "gone", text: "dog" }, { text: "" }],
    currentDeckId: "B",
    sessions: { B: { smart: null }, gone: {} },
  });
  assert.deepEqual(d.lists.map((l) => l.name), ["Chinese", "English"]);
  assert.deepEqual(d.cards.map((c) => c.listId), ["B", "A"], "orphan card goes to the first list");
  assert.deepEqual(d.selectedListIds, ["B"]);
  assert.deepEqual(Object.keys(d.sessions), ["B"]);
});

test("normalizeData: selection keeps list order, drops unknown ids, never empty", () => {
  const lists = [{ id: "A", name: "a" }, { id: "B", name: "b" }, { id: "C", name: "c" }];
  assert.deepEqual(normalizeData({ lists, selectedListIds: ["C", "x", "A"] }).selectedListIds, ["A", "C"]);
  assert.deepEqual(normalizeData({ lists, selectedListIds: ["x"] }).selectedListIds, ["A"]);
  const d = normalizeData({ lists, sessions: { "A+C": {}, "A+gone": {} } });
  assert.deepEqual(Object.keys(d.sessions), ["A+C"]);
});

test("recordResult updates counters and caps history", () => {
  let c = newCard("大", 0);
  for (let i = 0; i < 25; i++) c = recordResult(c, i % 2 === 0, 1000 + i);
  assert.equal(c.seen, 25);
  assert.equal(c.correct, 13);
  assert.equal(c.history.length, 20);
  assert.equal(c.lastSeen, 1024);
});

test("mastery: new 0.5, misses lower it, recent answers dominate", () => {
  assert.equal(mastery(newCard("大")), 0.5);
  assert.ok(mastery(withHistory("a", [0])) < 0.5);
  assert.ok(mastery(withHistory("a", [1, 1, 1])) > 0.75);
  // Same counts, different recency: recently-learned beats recently-forgotten.
  assert.ok(mastery(withHistory("a", [0, 0, 1, 1])) > mastery(withHistory("b", [1, 1, 0, 0])));
});

test("level buckets", () => {
  assert.equal(level(newCard("a")), "new");
  assert.equal(level(withHistory("a", [0, 0])), "weak");
  assert.equal(level(withHistory("a", [0, 1])), "learning");
  assert.equal(level(withHistory("a", [1, 1, 1])), "strong");
});

test("priority: weak > new > strong; strong cards climb back as days pass", () => {
  const now = 100 * DAY;
  const weak = withHistory("w", [0, 0, 0], now);
  const fresh = newCard("n");
  const strong = withHistory("s", [1, 1, 1, 1, 1], now);
  assert.ok(priority(weak, now) > priority(fresh, now));
  assert.ok(priority(fresh, now) > priority(strong, now));
  assert.ok(priority(strong, now + 10 * DAY) > priority(strong, now) * 2);
});

test("smart queue: right size, unique, weakest first", () => {
  const now = 100 * DAY;
  const cards = [
    withHistory("s1", [1, 1, 1, 1], now),
    withHistory("w1", [0, 0, 0], now),
    newCard("n1"),
    withHistory("s2", [1, 1, 1, 1], now),
    withHistory("w2", [1, 0, 0], now),
  ];
  const q = buildSmartQueue(cards, 3, { now, rng: rng(1) });
  assert.equal(q.length, 3);
  assert.equal(new Set(q).size, 3);
  const pri = Object.fromEntries(cards.map((c) => [c.id, priority(c, now)]));
  for (let i = 1; i < q.length; i++) assert.ok(pri[q[i - 1]] >= pri[q[i]]);
  // Asking for more than exist returns everything.
  assert.equal(buildSmartQueue(cards, 50, { now, rng: rng(2) }).length, 5);
});

test("smart queue: weak cards are picked much more often than strong ones", () => {
  const now = 100 * DAY;
  const cards = [];
  for (let i = 0; i < 10; i++) cards.push(withHistory(`w${i}`, [0, 0, 1, 0], now));
  for (let i = 0; i < 10; i++) cards.push(withHistory(`s${i}`, [1, 1, 1, 1, 1], now));
  const weakIds = new Set(cards.slice(0, 10).map((c) => c.id));
  let weak = 0;
  let strong = 0;
  const r = rng(42);
  for (let t = 0; t < 300; t++) {
    for (const id of buildSmartQueue(cards, 5, { now, rng: r })) weakIds.has(id) ? weak++ : strong++;
  }
  assert.ok(weak > strong * 4, `weak=${weak} strong=${strong}`);
  assert.ok(strong > 0, "strong cards should still appear sometimes");
});

test("scan session: strict order, records stats, no repeats", () => {
  let cards = addItems([], ["一", "二", "三"], "d").cards;
  let session = createSession("scan", cards.map((c) => c.id));
  ({ session, cards } = answer(session, cards, true, { now: 5 }));
  ({ session, cards } = answer(session, cards, false, { now: 6 }));
  ({ session, cards } = answer(session, cards, true, { now: 7 }));
  assert.ok(sessionDone(session));
  assert.equal(session.queue.length, 3);
  assert.deepEqual(cards.map((c) => [c.seen, c.correct]), [[1, 1], [1, 0], [1, 1]]);
  const s = summarize(session);
  assert.equal(s.known, 2);
  assert.deepEqual(s.missedIds, [cards[1].id]);
});

/** Positions of a card in the queue. */
const at = (queue, id) => queue.map((q, i) => (q.id === id ? i : -1)).filter((i) => i >= 0);

test("smart session: a miss comes back after MISS_GAP cards, at most MAX_REPEATS times, stats recorded once", () => {
  let cards = addItems([], Array.from({ length: 80 }, (_, i) => `w${i}`), "d").cards;
  const ids = cards.map((c) => c.id);
  let session = createSession("smart", ids);
  ({ session, cards } = answer(session, cards, false)); // miss the first card
  assert.equal(MISS_GAP, 20);
  assert.equal(session.queue[1 + MISS_GAP].id, ids[0]);
  assert.equal(session.queue[1 + MISS_GAP].record, false);
  assert.equal(session.queue[1 + MISS_GAP].bonus, true);
  assert.equal(progress(session).done, 1, "the re-shown miss does not count as progress");
  // Keep missing it every time it shows up; everything else is remembered.
  let guard = 0;
  while (!sessionDone(session) && guard++ < 200) {
    const isFirst = session.queue[session.pos].id === ids[0];
    ({ session, cards } = answer(session, cards, !isFirst));
  }
  const seenAt = at(session.queue, ids[0]);
  assert.equal(seenAt.length, 1 + MAX_REPEATS);
  for (let k = 1; k < seenAt.length; k++) assert.ok(seenAt[k] - seenAt[k - 1] > MISS_GAP, `came back after ${seenAt[k] - seenAt[k - 1] - 1} cards`);
  assert.equal(cards[0].seen, 1, "repeats must not change stats");
  assert.equal(summarize(session).missed, 1);
});

test("a miss near the end of a round doesn't come back (fewer than MISS_GAP cards left)", () => {
  let cards = addItems([], Array.from({ length: 30 }, (_, i) => `w${i}`), "d").cards;
  let session = createSession("smart", cards.map((c) => c.id));
  for (let i = 0; i < 15; i++) ({ session, cards } = answer(session, cards, true));
  const missed = session.queue[session.pos].id;
  ({ session, cards } = answer(session, cards, false));
  assert.equal(session.queue.length, 30, "no copy added: only 14 cards were left");
  assert.equal(at(session.queue, missed).length, 1);
  assert.deepEqual(summarize(session).missedIds, [missed], "still offered in 'Practice these again'");
});

test("planned repeats of a missed card are moved out of the next MISS_GAP cards when possible", () => {
  const now = 100 * DAY;
  // 25 cards in a 60-card round: cards repeat, but there are enough to keep a missed one away.
  const cards0 = Array.from({ length: 25 }, (_, i) => withHistory(`c${i}`, i % 3 ? [1, 1] : [0, 0], now));
  for (let seed = 1; seed <= 20; seed++) {
    let cards = cards0;
    let session = createSmartSession(cards, 60, { now, rng: rng(seed) });
    const missed = session.queue[0].id;
    ({ session, cards } = answer(session, cards, false, { now, rng: rng(seed + 100) }));
    const next = session.queue.slice(1, 1 + MISS_GAP).map((q) => q.id);
    assert.ok(!next.includes(missed), `seed ${seed}: missed card back within ${MISS_GAP} cards`);
    assert.ok(noBackToBack(session.queue), `seed ${seed}: back-to-back after the swap`);
    assert.equal(progress(session).total, 60, "the round keeps its length");
  }
});

test("endless: a missed card returns MISS_GAP turns later, not sooner", () => {
  let cards = addItems([], Array.from({ length: 30 }, (_, i) => `w${i}`), "d").cards;
  let session = createSmartSession(cards, 0, { rng: rng(5) });
  const r = rng(6);
  const misses = []; // [position, id]
  for (let i = 0; i < 150; i++) {
    const ok = r() > 0.25;
    if (!ok) misses.push([session.pos, session.queue[session.pos].id]);
    ({ session, cards } = answer(session, cards, ok, { rng: r }));
  }
  const shown = session.queue.slice(0, session.pos);
  for (const [pos, id] of misses) {
    const nextAt = shown.findIndex((q, i) => i > pos && q.id === id);
    if (nextAt >= 0) assert.ok(nextAt - pos > MISS_GAP, `card missed at ${pos} came back at ${nextAt}`);
  }
  assert.ok(shown.some((q) => q.bonus), "booked returns do happen");
});

test("practice session never changes stats", () => {
  let cards = addItems([], ["一", "二"], "d").cards;
  let session = createSession("practice", cards.map((c) => c.id), { record: false });
  while (!sessionDone(session)) ({ session, cards } = answer(session, cards, true));
  assert.deepEqual(cards.map((c) => c.seen), [0, 0]);
});

test("skipMissing jumps over deleted cards", () => {
  const cards = addItems([], ["一", "二", "三"], "d").cards;
  const session = createSession("scan", cards.map((c) => c.id));
  const after = skipMissing(session, cards.slice(1));
  assert.equal(after.pos, 1);
});

test("backup round-trip with lists", () => {
  const lists = [{ id: "A", name: "Chinese", createdAt: 1 }, { id: "B", name: "English", createdAt: 2 }];
  let cards = addItems([], ["大", "小"], "A").cards;
  cards = addItems(cards, ["cat"], "B").cards;
  cards = [recordResult(cards[0], true, 9), cards[1], cards[2]];
  const back = parseBackup(exportData({ lists, cards, settings: { sessionSize: 30 } }));
  assert.deepEqual(back.lists, lists.map((l) => ({ ...l, updatedAt: l.createdAt })));
  assert.deepEqual(back.cards, cards);
  assert.equal(back.settings.sessionSize, 30);
  assert.throws(() => parseBackup("{}"), /not a Peekaboo backup/);
  assert.throws(() => parseBackup("nope"), /not JSON/);
});

test("older backups still restore (Hanzi Cards, and the decks format)", () => {
  const old = JSON.stringify({ app: "hanzi-flashcards", version: 1, cards: [{ id: "x", text: "大", seen: 1, correct: 1, history: [1] }] });
  const back = parseBackup(old);
  assert.equal(back.lists.length, 1);
  assert.equal(back.cards[0].listId, back.lists[0].id);
  const decks = JSON.stringify({ app: "peekaboo", version: 2, decks: [{ id: "D", name: "Words" }], cards: [{ id: "y", deckId: "D", text: "cat" }] });
  const back2 = parseBackup(decks);
  assert.deepEqual(back2.lists.map((l) => l.name), ["Words"]);
  assert.equal(back2.cards[0].listId, "D");
});

function noBackToBack(queue) {
  for (let i = 1; i < queue.length; i++) if (queue[i].id === queue[i - 1].id) return false;
  return true;
}

test("smart round with plenty of cards: N distinct cards, weakest first", () => {
  const cards = addItems([], Array.from({ length: 30 }, (_, i) => `w${i}`), "d").cards;
  const s = createSmartSession(cards, 10, { rng: rng(3) });
  assert.equal(s.queue.length, 10);
  assert.equal(new Set(s.queue.map((q) => q.id)).size, 10);
  assert.deepEqual(progress(s), { done: 0, total: 10 });
});

test("smart round on a small list: still N turns, weak cards repeat more, never back-to-back", () => {
  const now = 100 * DAY;
  const weak = withHistory("weak", [0, 0, 0], now);
  const cards = [weak, withHistory("s1", [1, 1, 1, 1], now), withHistory("s2", [1, 1, 1, 1], now), withHistory("s3", [1, 1, 1, 1], now)];
  let weakTurns = 0;
  for (let seed = 1; seed <= 50; seed++) {
    const s = createSmartSession(cards, 10, { now, rng: rng(seed) });
    assert.equal(s.queue.length, 10);
    assert.ok(noBackToBack(s.queue), "same card twice in a row");
    assert.equal(new Set(s.queue.map((q) => q.id)).size, 4, "every card appears");
    weakTurns += s.queue.filter((q) => q.id === weak.id).length;
  }
  assert.ok(weakTurns / 50 > 10 / 4, `weak card should get more than its share, got ${weakTurns / 50} per round`);
});

test("endless round: keeps going, never back-to-back, records each card once, ends with finish", () => {
  let cards = addItems([], ["一", "二", "三", "四", "五"], "d").cards;
  let session = createSmartSession(cards, 0, { rng: rng(7) });
  assert.equal(progress(session).total, null);
  const r = rng(8);
  for (let i = 0; i < 60; i++) {
    assert.ok(!sessionDone(session));
    const ok = r() > 0.3;
    ({ session, cards } = answer(session, cards, ok, { rng: r }));
  }
  assert.ok(!sessionDone(session), "endless rounds do not run out");
  assert.ok(noBackToBack(session.queue.slice(0, session.pos + 1)), "same card twice in a row");
  assert.equal(progress(session).done > 40, true);
  assert.deepEqual(cards.map((c) => c.seen), [1, 1, 1, 1, 1], "only the first answer per card counts");
  session = finishSession(session);
  assert.ok(sessionDone(session));
  assert.equal(summarize(session).answered, 5);
});

test("endless round on a one-card list still works", () => {
  let cards = addItems([], ["一"], "d").cards;
  let session = createSmartSession(cards, 0, { rng: rng(1) });
  for (let i = 0; i < 5; i++) ({ session, cards } = answer(session, cards, i % 2 === 0, { rng: rng(i) }));
  assert.ok(!sessionDone(session));
  assert.equal(session.queue[session.pos].id, cards[0].id);
});

test("missed card is not added again when it is already coming up", () => {
  let cards = addItems([], ["一", "二"], "d").cards;
  let session = createSmartSession(cards, 6, { rng: rng(2) });
  const before = session.queue.length;
  ({ session, cards } = answer(session, cards, false));
  assert.equal(session.queue.length, before, "a 2-card round already repeats it");
});

test("isEnglishWord and cleanBack", () => {
  assert.ok(isEnglishWord("ice cream"));
  assert.ok(!isEnglishWord("大象"));
  assert.ok(!isEnglishWord("7 + 5"));
  assert.ok(!isEnglishWord("大 big"), "mixed Chinese text is left alone");
  assert.equal(cleanBack(null), null);
  assert.equal(cleanBack({ en: " ", zh: "" }), null);
  assert.deepEqual(cleanBack({ en: " Hi ", zh: "你好", example: "Hi!", source: "evil", x: 1 }),
    { senses: [{ pos: "", en: "Hi", zh: "你好" }], en: "Hi", zh: "你好", example: "Hi!" }, "an older one-meaning back becomes one sense");
  assert.deepEqual(cleanBack({ en: "", zh: "", example: "", source: "dictionary", checked: true }),
    { senses: [], en: "", zh: "", example: "", source: "dictionary", checked: true }, "nothing-found marker is kept");
  const many = cleanBack({ senses: [{ pos: "noun", en: "A", zh: "甲" }, { pos: "verb", en: "", zh: "" }, ..."BCDEFGHIJ".split("").map((en) => ({ en }))] });
  assert.deepEqual(many.senses.map((s) => s.en), ["A", "B", "C", "D", "E", "F", "G", "H"], "empty meanings dropped, at most eight kept");
  assert.deepEqual([many.en, many.zh], ["A", "甲"], "en / zh repeat the first meaning");
  const url = "https://media.merriam-webster.com/audio/prons/en/us/mp3/a/apple001.mp3";
  assert.equal(cleanBack({ en: "x", audio: url }).audio, url, "a Merriam-Webster recording is kept");
  assert.equal("audio" in cleanBack({ en: "x", audio: "https://evil.example/a.mp3" }), false, "other audio URLs are dropped");
});
