import * as core from "./core.js";
import * as store from "./store.js";
import * as sync from "./sync.js";
import * as remote from "./remote.js";
import * as explain from "./explain.js";

// Which deploy this code is (written by the deploy workflow; absent in a local checkout).
const { VERSION = "dev", BUILT = "" } = await import("./version.js").catch(() => ({}));

const app = document.getElementById("app");
const toastEl = document.getElementById("toast");
const textFileInput = document.getElementById("file-text");
const backupFileInput = document.getElementById("file-backup");

// Screens: signin → (create-account) → home (card sets) → set (study page) → study / card / add.
let meta = store.loadMeta(); // which accounts this login can open
let user = null; // signed-in Supabase user
let state = null; // the open account's data (see store.loadAccount)
let view = { name: "loading" };
let undoStack = []; // snapshots for Undo during a study run
let fileTarget = null; // where the next picked text file goes: { listId } or { newList: true }
let wakeLock = null;

const UNDO_ICON =
  '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>';
const MODE_LABEL = { scan: "Full scan", smart: "Smart review", practice: "Practice" };
const LEVEL_LABEL = { new: "New", weak: "Weak", learning: "Learning", strong: "Strong" };
const LEVELS = ["new", "weak", "learning", "strong"];
const DEFAULT_ROUND = 20;
const ROUND_MIN = 10;
const ROUND_MAX = 100;
const ROUND_STEP = 5;
const ENDLESS_NOTCH = ROUND_MAX + ROUND_STEP; // the slider's last position = Endless
const FONTS = [
  { id: "kai", label: "楷 Kai" },
  { id: "song", label: "宋 Song" },
  { id: "hei", label: "黑 Hei" },
];
const MAX_GRID_CHARS = 4; // Chinese up to this length gets 田字格 squares
const NEEDS_ACCOUNT = new Set(["home", "set", "study", "card", "add", "settings", "members", "accounts"]);

// ---------- helpers ----------

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const listById = (id) => state.lists.find((l) => l.id === id);
const cardById = (id) => state.cards.find((c) => c.id === id);
const listCards = (id) => core.listCards(state.cards, id);
const selectedIds = () => state.selectedListIds;
const selKey = () => core.selectionKey(selectedIds());
/** Cards being studied: every chosen set, set by set. */
const studyCards = () => core.cardsInLists(state.cards, state.lists, selectedIds());
const accountId = () => state.account.id;
const myRole = () => meta.accounts.find((a) => a.id === state?.account.id)?.role;

function selectionLabel() {
  const ids = selectedIds();
  if (ids.length === 1) return listById(ids[0])?.name || "";
  if (ids.length === state.lists.length) return "All card sets";
  const joined = ids.map((id) => listById(id)?.name).join(" + ");
  return joined.length <= 32 ? joined : `${ids.length} card sets`;
}

function setSelection(ids) {
  const wanted = new Set(ids);
  state.selectedListIds = state.lists.map((l) => l.id).filter((id) => wanted.has(id));
  if (!state.selectedListIds.length && state.lists.length) state.selectedListIds = [state.lists[0].id];
  undoStack = [];
}

function getSession(mode, key = selKey()) {
  return state.sessions[key]?.[mode] || null;
}
function setSession(mode, session, key = selKey()) {
  state.sessions[key] = { ...(state.sessions[key] || {}), [mode]: session };
}
function activeSession(mode) {
  const s = getSession(mode);
  return s && !core.sessionDone(s) ? s : null;
}

/** Queue changes for the server. */
function queue(changes) {
  state.outbox = sync.enqueue(state.outbox, changes);
}
const queueSets = (lists, deletedAt = null) => queue({ sets: lists.map((l) => sync.setRow(l, accountId(), deletedAt)) });
const queueCards = (cards, deletedAt = null) => queue({ cards: cards.map((c) => sync.cardRow(c, accountId(), deletedAt)) });
function queueAccount() {
  state.account = { ...state.account, updatedAt: Date.now() };
  queue({ account: true });
}

function save() {
  if (state && !store.saveAccount(state)) toast("Could not save — storage is full or blocked.");
}
function commit() {
  save();
  render();
  scheduleSync();
}

let toastTimer;
let toastAction = null;
/** Short message at the top. `action` adds a button, e.g. { label: "Undo", run() {} }. */
function toast(msg, action = null) {
  toastAction = action;
  toastEl.innerHTML = `<span>${esc(msg)}</span>${action ? `<button type="button">${esc(action.label)}</button>` : ""}`;
  toastEl.classList.toggle("has-action", !!action);
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, action ? 4500 : 2800);
}
function hideToast() {
  toastEl.classList.remove("show", "has-action");
  toastAction = null;
}
toastEl.addEventListener("click", (e) => {
  if (e.target.closest("button") && toastAction) {
    const { run } = toastAction;
    hideToast();
    run();
  }
});

function go(name, extra = {}) {
  const leavingStudy = view.name === "study" && name !== "study";
  view = { name, ...extra };
  if (name === "study") hideToast();
  else releaseWakeLock();
  render();
  window.scrollTo(0, 0);
  if (leavingStudy) scheduleSync(300); // answers wait until the round is left (Undo stays possible)
}

function levelCounts(list) {
  const counts = { new: 0, weak: 0, learning: 0, strong: 0 };
  for (const c of list) counts[core.level(c)]++;
  return counts;
}

function levelBar(list) {
  const counts = levelCounts(list);
  const segs = ["weak", "learning", "strong", "new"]
    .filter((l) => counts[l])
    .map((l) => `<span class="seg ${l}" style="flex:${counts[l]}"></span>`)
    .join("");
  return `<div class="levelbar">${segs}</div>`;
}

const pct = (rate) => (rate == null ? "—" : `${Math.round(rate * 100)}%`);
const langAttr = (text) => (core.hasChinese(text) ? ' lang="zh-CN"' : "");

/** Rough width of a text in "average Latin letters" (Chinese characters are wider). */
function visualLength(text) {
  let n = 0;
  for (const ch of text) n += core.isChinese(ch) ? 1.8 : 1;
  return n;
}

/**
 * The big card face. Short Chinese → 田字格 squares; anything else → text
 * sized to fit (short phrases on one line, long ones wrap onto ~3 lines).
 */
function cardFace(text, extraClass = "") {
  const chars = [...text];
  if (core.isChinese(text) && chars.length <= MAX_GRID_CHARS) {
    const grid = state.settings.grid ? " grid" : "";
    return `<div class="glyph ${extraClass}" style="--n:${chars.length}" lang="zh-CN">${chars
      .map((ch) => `<span class="box${grid}"><span class="ch">${esc(ch)}</span></span>`)
      .join("")}</div>`;
  }
  const total = visualLength(text);
  const longest = Math.max(...text.split(" ").map(visualLength));
  const fit = Math.max(3, total <= 12 ? total : Math.max(longest, total / 3));
  return `<div class="word ${extraClass}" style="--len:${fit.toFixed(2)}"${langAttr(text)}>${esc(text)}</div>`;
}

/** A small card tile. In edit mode it shows ✕ and tapping removes the card. */
function tile(c, { link = false, edit = false, stat = false } = {}) {
  const lvl = core.level(c);
  const short = core.isChinese(c.text) && [...c.text].length <= MAX_GRID_CHARS;
  const tag = link || edit ? "button" : "span";
  const action = edit
    ? ` data-action="remove-card" data-id="${c.id}" aria-label="Remove ${esc(c.text)}"`
    : link
      ? ` data-action="open-card" data-id="${c.id}"`
      : "";
  const small = stat ? `<small>${c.seen ? pct(core.successRate(c)) : "new"}</small>` : "";
  return `<${tag} class="tile ${lvl}${short ? "" : " text"}${edit ? " editing" : ""}"${action}${langAttr(c.text)}>
    <span class="tile-text">${esc(c.text)}</span>${small}${edit ? '<i class="remove-x" aria-hidden="true">✕</i>' : ""}</${tag}>`;
}

async function keepAwake() {
  try {
    if ("wakeLock" in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => (wakeLock = null));
    }
  } catch {
    /* not supported or denied */
  }
}
function releaseWakeLock() {
  wakeLock?.release().catch(() => {});
  wakeLock = null;
}

const backBtn = (to, label = "Back") =>
  `<button class="icon-btn" data-action="go" data-to="${to}" aria-label="${label}">‹</button>`;

function segmented(action, options, current) {
  return `<div class="segmented">${options
    .map((o) => `<button class="${o.id === current ? "on" : ""}" data-action="${action}" data-value="${o.id}">${o.label}</button>`)
    .join("")}</div>`;
}

// ---------- sync ----------

let syncStatus = { kind: "idle", message: "" }; // idle | syncing | ok | offline | error
let syncing = false;
let syncAgain = false;
let syncTimer = null;

function scheduleSync(delay = 1500) {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(runSync, delay);
}

function syncLabel() {
  if (!state) return "";
  const waiting = sync.outboxSize(state.outbox);
  if (syncStatus.kind === "syncing") return "Syncing…";
  if (syncStatus.kind === "offline") return waiting ? `Offline · ${plural(waiting, "change")} waiting` : "Offline";
  if (syncStatus.kind === "error") return "Sync problem — tap to retry";
  if (waiting) return `${plural(waiting, "change")} to sync`;
  return state.lastSyncedAt ? "Synced" : "";
}

function showSyncStatus() {
  const el = document.querySelector("[data-sync-status]");
  if (el) {
    el.textContent = syncLabel();
    el.dataset.kind = syncStatus.kind;
  }
}

/**
 * Send the outbox, then fetch and merge what changed. Answers wait while a round
 * is open (so Undo can still drop them), unless `includeAnswers` (leaving the app).
 */
async function runSync({ includeAnswers = false } = {}) {
  if (!state || !user) return;
  if (!navigator.onLine) {
    syncStatus = { kind: "offline" };
    showSyncStatus();
    return;
  }
  if (syncing) {
    syncAgain = true;
    return;
  }
  syncing = true;
  const id = accountId();
  syncStatus = { kind: "syncing" };
  showSyncStatus();
  try {
    const holdAnswers = view.name === "study" && !includeAnswers;
    const sending = holdAnswers ? { ...state.outbox, reviews: [] } : state.outbox;
    await remote.push({ ...state, outbox: sending });
    if (state?.account.id !== id) return;
    state.outbox = sync.markSent(state.outbox, sending);
    save();
    const res = await remote.pull(id, state.cursor);
    if (state?.account.id !== id) return;
    state = { ...sync.applyRemote(state, res), cursor: res.cursor, lastSyncedAt: Date.now() };
    state.settings = store.cleanSettings(state.settings); // settings from other devices get the same checks
    save();
    syncStatus = { kind: "ok" };
    setTimeout(autoExplain, 0);
    // Refresh the screen with what arrived, except where it would interrupt (a round, typing).
    if (!["study", "add"].includes(view.name)) render();
    else showSyncStatus();
  } catch (err) {
    console.warn("sync failed", err);
    syncStatus = navigator.onLine ? { kind: "error", message: remote.explain(err) } : { kind: "offline" };
    showSyncStatus();
  } finally {
    syncing = false;
    if (syncAgain) {
      syncAgain = false;
      scheduleSync(300);
    }
  }
}

// ---------- accounts & sign-in ----------

async function boot() {
  if (!remote.configured) return go("setup");
  user = await remote.getUser();
  if (!user) return go("signin", { step: "email" });
  const known = meta.accounts.find((a) => a.id === meta.currentAccountId);
  if (known) {
    openAccount(known, { quiet: true }); // works offline from this device's copy
    refreshAccounts().catch(() => {});
  } else {
    await refreshAccounts({ open: true });
  }
}

/** Re-read which accounts this login can open (and accept invites). */
async function refreshAccounts({ open = false } = {}) {
  try {
    const list = await remote.myAccounts();
    meta = { ...meta, email: user.email, accounts: list };
    store.saveMeta(meta);
    if (!list.length) {
      state = null;
      return go("create-account");
    }
    const current = state && list.find((a) => a.id === state.account.id);
    if (open || !current) openAccount(list.find((a) => a.id === meta.currentAccountId) || list[0]);
    else if (NEEDS_ACCOUNT.has(view.name) && !["study", "add"].includes(view.name)) render();
  } catch (err) {
    if (!state) go("error", { message: remote.explain(err) });
    else throw err;
  }
}

function openAccount(acc, { quiet = false } = {}) {
  state = store.loadAccount(acc);
  meta = { ...meta, currentAccountId: acc.id };
  store.saveMeta(meta);
  undoStack = [];
  // Cards saved on this device before accounts existed move into the first account opened here.
  const legacy = store.loadLegacy();
  if (legacy) {
    state = sync.adoptLists(state, legacy);
    store.clearLegacy();
    toast(`Added ${plural(legacy.cards.length, "card")} from this device to ${acc.name}`);
  }
  save();
  if (!quiet || !NEEDS_ACCOUNT.has(view.name)) go("home");
  else render();
  scheduleSync(0);
}

async function afterSignIn(u) {
  user = u;
  meta = { email: u.email, accounts: [], currentAccountId: null };
  store.saveMeta(meta);
  go("loading");
  await refreshAccounts({ open: true });
}

async function signOutHere() {
  if (state && sync.outboxSize(state.outbox)) {
    await runSync();
    const left = sync.outboxSize(state?.outbox || sync.emptyOutbox());
    if (left && !confirm(`${plural(left, "change")} on this device haven't synced yet and will be lost. Sign out anyway?`)) return;
  }
  await remote.signOut().catch(() => {});
  forgetDevice();
}

function forgetDevice() {
  store.clearAccounts();
  meta = store.loadMeta();
  state = null;
  user = null;
  undoStack = [];
  go("signin", { step: "email" });
}

// ---------- views ----------

function centered(inner) {
  return `<section class="auth">
      <img class="auth-icon" src="icons/icon-192.png" alt="">
      <h1>Peekaboo</h1>
      ${inner}
    </section>`;
}

function loadingView() {
  return centered(`<p class="muted">Loading…</p>`);
}

function setupView() {
  return centered(`<p>Peekaboo isn't connected to its server yet.</p>
    <p class="muted small">Missing <code>js/config.js</code> — copy <code>js/config.example.js</code> and fill it in
    (the deploy workflow writes it from the repository secrets).</p>`);
}

function errorView() {
  return centered(`<p>${esc(view.message)}</p>
    <button class="btn primary big" data-action="retry-boot">Try again</button>
    <button class="btn link" data-action="sign-out">Sign out</button>`);
}

function signinView() {
  const step = view.step || "email";
  if (step === "code") {
    return centered(`
      <p>We sent a 6-digit code to<br><b>${esc(view.email)}</b></p>
      <form data-form="verify-code" class="auth-form">
        <input id="otp" class="code-input" inputmode="numeric" autocomplete="one-time-code" maxlength="6"
          pattern="[0-9]*" placeholder="123456" aria-label="Code" required>
        <button class="btn primary big" type="submit">Sign in</button>
      </form>
      <button class="btn link" data-action="send-code-again">Send a new code</button>
      <button class="btn link" data-action="signin-step" data-step="email">Use a different email</button>`);
  }
  if (step === "password") {
    return centered(`
      <form data-form="password" class="auth-form">
        <input id="email" type="email" autocomplete="email" placeholder="Email" value="${esc(view.email || "")}" required>
        <input id="password" type="password" autocomplete="current-password" placeholder="Password" required>
        <button class="btn primary big" type="submit">Sign in</button>
      </form>
      <button class="btn link" data-action="signin-step" data-step="email">Sign in with an email code instead</button>`);
  }
  return centered(`
    <p class="muted">Sign in or create an account with your email. We'll send you a code — no password needed.</p>
    <form data-form="send-code" class="auth-form">
      <input id="email" type="email" autocomplete="email" placeholder="Email" value="${esc(view.email || "")}" required>
      <button class="btn primary big" type="submit">Send code</button>
    </form>
    <button class="btn link" data-action="signin-step" data-step="password">Sign in with a password</button>`);
}

function createAccountView() {
  const hasOthers = meta.accounts.length > 0;
  return `
    ${hasOthers ? `<header class="top">${backBtn("settings")}<h1>New account</h1><span class="icon-btn"></span></header>` : ""}
    <section class="${hasOthers ? "" : "auth"}">
      ${hasOthers ? "" : `<img class="auth-icon" src="icons/icon-192.png" alt=""><h1>Create an account</h1>`}
      <p class="muted">One account per child. You'll need an invite code from us.</p>
      <form data-form="create-account" class="auth-form">
        <input id="acc-name" autocomplete="off" maxlength="50" placeholder="Child's name" required>
        <input id="acc-code" autocomplete="off" autocapitalize="characters" placeholder="Invite code (e.g. 7F3A-91C2-E04B)" required>
        <button class="btn primary big" type="submit">Create account</button>
      </form>
      ${
        hasOthers
          ? ""
          : `<p class="muted small">Joining a family member's account instead? Ask them to invite <b>${esc(meta.email || user?.email)}</b>, then tap below.</p>
             <button class="btn" data-action="check-invites">Check for invites</button>
             <button class="btn link" data-action="sign-out">Sign out</button>`
      }
    </section>`;
}

function homeView() {
  const selecting = !!view.select;
  const picked = new Set(view.picked || []);
  const rows = state.lists
    .map((l) => {
      const cards = listCards(l.id);
      const on = picked.has(l.id);
      const action = selecting
        ? `data-action="pick-set" data-id="${l.id}" role="checkbox" aria-checked="${on}"`
        : `data-action="open-set" data-id="${l.id}"`;
      return `<button class="set-row${selecting ? " picking" : ""}${on ? " on" : ""}" ${action}>
        ${selecting ? `<span class="tick">${on ? "✓" : ""}</span>` : ""}
        <span class="set-main">
          <span class="set-name">${esc(l.name)}</span>
          <span class="set-count">${plural(cards.length, "card")}${selecting ? "" : " ›"}</span>
          ${cards.length ? levelBar(cards) : ""}
        </span>
      </button>`;
    })
    .join("");
  const many = state.lists.length > 1;
  const switcher = meta.accounts.length > 1;
  return `
    <header class="top">
      <button class="brand" ${switcher ? 'data-action="go" data-to="accounts"' : 'data-action="noop"'} aria-label="Account">
        <img src="icons/icon-192.png" alt="">
        <span class="brand-text"><small>Peekaboo</small><span>${esc(state.account.name)}${switcher ? " <i>▾</i>" : ""}</span></span>
      </button>
      <button class="icon-btn" data-action="go" data-to="settings" aria-label="Settings">⚙︎</button>
    </header>
    <button class="sync-status" data-action="sync-now" data-sync-status data-kind="${syncStatus.kind}">${esc(syncLabel())}</button>
    <div class="section-head">
      <h2>Card sets</h2>
      ${many ? `<button class="btn link small" data-action="${selecting ? "select-cancel" : "select-start"}">${selecting ? "Cancel" : "Study several"}</button>` : ""}
    </div>
    ${selecting ? `<p class="muted small">Tick the card sets to study together.</p>` : ""}
    ${state.lists.length ? `<div class="set-list">${rows}</div>` : `<p class="muted">No card sets yet. Make one for this week's words.</p>`}
    ${
      selecting
        ? `<div class="select-bar">
            <button class="btn" data-action="pick-all">${picked.size === state.lists.length ? "Clear" : "Select all"}</button>
            <button class="btn primary" data-action="study-picked" ${picked.size ? "" : "disabled"}>${
              picked.size ? `Study ${plural(picked.size, "set")}` : "Pick sets"
            }</button>
          </div>`
        : `<div class="actions">
            <button class="btn" data-action="new-list">＋ New card set</button>
            <button class="btn" data-action="new-list-file">New set from file…</button>
          </div>
          ${!state.cards.length ? `<p class="muted small center">Or <button class="inline-link" data-action="sample">try a sample set</button>.</p>` : ""}`
    }`;
}

function setView() {
  const ids = selectedIds();
  if (!ids.length) return homeView();
  const single = ids.length === 1;
  const l = listById(ids[0]);
  const list = studyCards();
  const n = list.length;
  const editing = !!view.edit;
  const header = `<header class="top">${backBtn("home")}
      <h1>${esc(selectionLabel())}</h1>
      ${single ? `<button class="icon-btn" data-action="go-add" aria-label="Add cards">＋</button>` : `<span class="icon-btn"></span>`}
    </header>
    ${single ? "" : `<div class="chips">${ids.map((id) => `<button class="chip" data-action="open-set" data-id="${id}">${esc(listById(id).name)}</button>`).join("")}</div>`}`;

  if (!n) {
    return `${header}
      <section class="empty small-empty">
        <p>No cards in this set yet.<br>Chinese characters, English words, anything.</p>
        <button class="btn primary big" data-action="go-add">＋ Add cards</button>
      </section>
      ${single ? manageSetPanel(l) : ""}`;
  }

  const counts = levelCounts(list);
  const scan = activeSession("scan");
  const smart = activeSession("smart");
  const len = roundLength();
  const progressText = (s) => {
    const p = core.progress(s);
    return p.total == null ? `Continue · ${p.done} done` : `Continue ${p.done + 1} / ${p.total}`;
  };
  const scanSub = scan ? progressText(scan) : plural(n, "card");
  const smartSub = smart ? progressText(smart) : len === 0 ? "Endless" : plural(len, "card");
  const legend = LEVELS.map((x) => `<span><i class="dot ${x}"></i>${counts[x]} ${LEVEL_LABEL[x]}</span>`).join("");

  const groups = ids
    .map((id) => {
      const cards = listCards(id);
      if (!cards.length) return "";
      const head = single ? "" : `<h3 class="group-head">${esc(listById(id).name)}</h3>`;
      return `${head}<div class="tiles card-list">${cards.map((c) => tile(c, { link: true, edit: editing, stat: true })).join("")}</div>`;
    })
    .join("");

  return `${header}
    <section class="overview">
      <div class="total"><b>${n}</b> ${n === 1 ? "card" : "cards"}</div>
      ${levelBar(list)}
      <div class="legend">${legend}</div>
    </section>
    <section class="modes">
      <div class="mode">
        <button class="mode-card scan" data-action="start" data-mode="scan">
          <span class="mode-title">Full scan</span><span class="mode-sub">${scanSub}</span>
        </button>
        ${scan ? `<button class="btn link small" data-action="restart" data-mode="scan">Start over</button>` : ""}
      </div>
      <div class="mode">
        <button class="mode-card smart" data-action="start" data-mode="smart">
          <span class="mode-title">Smart review</span><span class="mode-sub">${smartSub}</span>
        </button>
        ${smart ? `<button class="btn link small" data-action="restart" data-mode="smart">New round</button>` : ""}
      </div>
    </section>
    ${lengthPicker()}
    <div class="section-head">
      <h2>Cards</h2>
      <span>
        <button class="btn link small" data-action="toggle-edit">${editing ? "Done" : "Edit"}</button>
        ${single ? `<button class="btn link small" data-action="go-add">＋ Add</button>` : ""}
      </span>
    </div>
    ${editing ? `<p class="muted small">Tap ✕ to remove a card from its set.</p>` : ""}
    ${groups}
    ${single ? manageSetPanel(l) : `<section class="panel"><button class="btn" data-action="reset-progress">Reset progress</button></section>`}`;
}

/**
 * Smart round length: one slider — ROUND_MIN–ROUND_MAX cards in steps of
 * ROUND_STEP, and one more notch at the far right for Endless (stored as 0).
 */
function roundLength() {
  const len = state.settings.smartLength;
  if (len === 0) return 0;
  if (!(len > 0)) return DEFAULT_ROUND;
  return Math.min(Math.max(len, ROUND_MIN), ROUND_MAX); // e.g. an older 5-card setting → 10
}
const lengthFromSlider = (v) => (Number(v) > ROUND_MAX ? 0 : Number(v));
const lengthLabel = (len) => (len === 0 ? "∞ Endless" : plural(len, "card"));

function lengthPicker() {
  const len = roundLength();
  const label = lengthLabel(len);
  return `<div class="length-row">
      <label for="round-slider">Smart round</label>
      <input id="round-slider" type="range" min="${ROUND_MIN}" max="${ENDLESS_NOTCH}" step="${ROUND_STEP}"
        value="${len === 0 ? ENDLESS_NOTCH : len}" data-action="round-slider" aria-valuetext="${label}">
      <output for="round-slider" data-round-label>${label}</output>
      <span class="round-scale" aria-hidden="true"><span>${ROUND_MIN}</span><span>∞</span></span>
    </div>`;
}

function manageSetPanel(l) {
  return `<section class="panel">
      <button class="btn" data-action="rename-list" data-id="${l.id}">Rename card set</button>
      <button class="btn" data-action="reset-progress">Reset progress</button>
      <button class="btn danger" data-action="delete-list" data-id="${l.id}">Delete card set</button>
    </section>`;
}

function studyView() {
  const mode = view.mode;
  let session = getSession(mode);
  if (!session) return setView();
  const skipped = core.skipMissing(session, state.cards);
  if (skipped !== session) {
    setSession(mode, (session = skipped));
    save();
  }
  if (core.sessionDone(session)) return summaryView(mode, session);

  const item = session.queue[session.pos];
  const card = cardById(item.id);
  const p = core.progress(session);
  const endless = p.total == null;
  const counter = item.bonus ? "again" : endless ? `#${p.done + 1}` : `${p.done + 1} / ${p.total}`;
  const bar = endless ? "" : `<div class="progress"><span style="width:${(p.done / p.total) * 100}%"></span></div>`;

  return `
    <div class="study">
      <header class="study-top">
        <button class="icon-btn" data-action="go" data-to="set" aria-label="Close">✕</button>
        <div class="study-meta"><span class="mode-name">${MODE_LABEL[mode]}${endless ? " · endless" : ""}</span><span class="counter">${counter}</span></div>
        <button class="icon-btn" data-action="undo" aria-label="Undo" ${undoStack.length ? "" : "disabled"}>${UNDO_ICON}</button>
      </header>
      ${bar}
      ${studyCard(card, item)}
      <div class="answer">
        <button class="btn answer-btn no" data-action="mark" data-ok="0"><b>✗</b> Not yet</button>
        <button class="btn answer-btn yes" data-action="mark" data-ok="1"><b>✓</b> Got it</button>
      </div>
      ${endless ? `<button class="btn link finish" data-action="finish">Finish round</button>` : ""}
    </div>`;
}

// ---------- audio (English words) ----------
// Merriam-Webster's recording when the card has one, played with the Web Audio API (an
// <audio> element would show up in the iPhone's Now Playing); otherwise, or when it can't
// be fetched (offline), the device's own English voice.
let audioCtx = null;
let playing = null;
const recordings = new Map(); // recording URL → Promise<AudioBuffer>

/** The audio context, created and resumed inside a tap (iOS only allows sound after one). */
function audioContext() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    // iOS 17+: play like media (also with the silent switch on), not like a ringtone.
    try {
      if (navigator.audioSession) navigator.audioSession.type = "playback";
    } catch {
      /* older iOS */
    }
    audioCtx = new Ctx();
  }
  if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
  return audioCtx;
}

/** Fetch and decode a recording once; later plays are instant. */
function loadRecording(url) {
  if (!recordings.has(url)) {
    const ctx = audioCtx || audioContext();
    const p = remote
      .fetchRecording(url)
      .then((bytes) => new Promise((ok, bad) => ctx.decodeAudioData(bytes, ok, bad)))
      .catch((err) => {
        recordings.delete(url); // try again next time
        throw err;
      });
    recordings.set(url, p);
  }
  return recordings.get(url);
}

/** Fetch the recording of the card now showing, so 🔊 plays at once. */
function prefetchRecording(card) {
  const url = card?.back?.audio;
  if (url && remote.configured && navigator.onLine && !recordings.has(url)) loadRecording(url).catch(() => {});
}

function speakWithVoice(text) {
  if (!("speechSynthesis" in window)) return false;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "en-US";
  u.rate = 0.85;
  const voices = speechSynthesis.getVoices();
  const voice = voices.find((v) => v.lang === "en-US" && v.localService) || voices.find((v) => v.lang?.startsWith("en"));
  if (voice) u.voice = voice;
  speechSynthesis.speak(u);
  return true;
}

function sayWord(card) {
  if (!card || !core.isEnglishWord(card.text)) return;
  const ctx = audioContext(); // inside the tap
  try {
    playing?.stop();
  } catch {
    /* already ended */
  }
  playing = null;
  if ("speechSynthesis" in window) speechSynthesis.cancel();
  const url = card.back?.audio;
  if (!url || !ctx || !remote.configured) {
    speakWithVoice(card.text);
    return;
  }
  loadRecording(url).then(
    (buffer) => {
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(ctx.destination);
      src.start();
      playing = src;
    },
    () => speakWithVoice(card.text),
  );
}

/** A speaker control (a span: it sits inside the flip area, which is itself a button). */
const speakButton = (card) =>
  core.isEnglishWord(card.text)
    ? `<span class="speak" role="button" tabindex="0" data-action="speak" data-id="${card.id}" aria-label="Say ${esc(card.text)}">🔊</span>`
    : "";

/** The card in a round: front (the word) or, for English words, a tap-to-flip back. */
function studyCard(card, item) {
  const badge = item.bonus ? `<span class="badge">once more · 再来一次</span>` : "";
  const flippable = core.isEnglishWord(card.text) || core.hasBackText(card.back);
  if (!flippable) return `<div class="card-stage">${badge}${cardFace(card.text, "pop")}</div>`;
  prefetchRecording(card);
  if (!view.flipped) {
    return `<div class="card-stage flip" role="button" tabindex="0" data-action="flip" aria-label="Show the meaning">${badge}${cardFace(card.text, "pop")}
      ${speakButton(card)}<span class="flip-hint">Tap to see the meaning</span></div>`;
  }
  // A div, not a button: a long back scrolls inside it, which iOS doesn't do inside a button.
  return `<div class="card-stage flip" role="button" tabindex="0" data-action="flip" aria-label="Show the word">${cardBack(card)}
    <span class="flip-hint">Tap to flip back</span></div>`;
}

/** Merriam-Webster's logo, shown with its definitions (required by its API terms). */
function mwCredit() {
  return `<div class="mw-credit"><picture>
      <source srcset="icons/mw-logo-dark.png" media="(prefers-color-scheme: dark)">
      <img src="icons/mw-logo-light.png" width="50" height="50" alt="Merriam-Webster">
    </picture><span>English: Merriam-Webster</span></div>`;
}

/** The back of a card, showing the parts chosen in Settings. */
function cardBack(card, { inDetail = false } = {}) {
  // The card's own page always shows everything (that's where it's edited); rounds follow Settings.
  const st = inDetail ? { backEn: true, backZh: true, backExample: true } : state.settings;
  const b = core.hasBackText(card.back) ? card.back : null;
  const word = inDetail ? "" : `<div class="back-word"${langAttr(card.text)}>${esc(card.text)} ${speakButton(card)}</div>`;
  if (!b) {
    const note = explaining.has(card.id)
      ? "Writing the explanation…"
      : "No explanation found. Open the card from its set to write one.";
    return `<div class="card-back">${word}<p class="muted">${note}</p></div>`;
  }
  // Up to three meanings, each with its part of speech, English and Chinese (as chosen in
  // Settings); the example sentence goes with the first one.
  const example = st.backExample && b.example ? `<p class="back-example">“${esc(b.example)}”</p>` : "";
  const items = core
    .backSenses(b)
    .map((s, i) => ({
      pos: s.pos,
      en: st.backEn && s.en ? `<p class="back-en">${esc(s.en)}</p>` : "",
      zh: st.backZh && s.zh ? `<p class="back-zh" lang="zh-CN">${esc(s.zh)}</p>` : "",
      ex: i === 0 ? example : "",
    }))
    .filter((x) => x.en || x.zh);
  const mw = st.backEn && b.source === "dictionary" && core.backSenses(b).some((s) => s.en);
  // In a round the first SHOWN_SENSES meanings show; "More meanings" opens the rest.
  // (A span, not a button: the whole card is the flip button.)
  const hidden = inDetail || view.moreSenses ? 0 : Math.max(0, items.length - core.SHOWN_SENSES);
  const shown = hidden ? items.slice(0, core.SHOWN_SENSES) : items;
  const toggle = inDetail || items.length <= core.SHOWN_SENSES
    ? ""
    : `<span class="more-senses" role="button" tabindex="0" data-action="more-senses">${
        hidden ? `More meanings (${hidden}) ▾` : "Fewer meanings ▴"
      }</span>`;
  let body;
  if (items.length > 1) {
    body = `<ol class="senses">${shown
      .map(
        (x, i) => `<li class="sense"><span class="sense-n" aria-hidden="true">${"①②③④⑤⑥⑦⑧"[i]}</span><div>
          ${x.pos ? `<span class="pos">${esc(x.pos)}</span>` : ""}${x.en}${x.zh}${x.ex}</div></li>`,
      )
      .join("")}</ol>${toggle}`;
  } else if (items.length === 1) {
    const x = items[0];
    body = `${x.pos ? `<span class="pos">${esc(x.pos)}</span>` : ""}${x.en}${x.zh}${example}`;
  } else {
    body = example || `<p class="muted small">Nothing to show — choose English, Chinese or the example in Settings → Back of the card.</p>`;
  }
  return `<div class="card-back${inDetail ? " in-detail" : ""}">${word}${body}${mw ? mwCredit() : ""}</div>`;
}

function summaryView(mode, session) {
  const s = core.summarize(session);
  const missed = s.missedIds.map(cardById).filter(Boolean);
  const title = { scan: "Full scan done!", smart: "Round done!", practice: "Practice done!" }[mode];
  const cheer = s.answered && s.known === s.answered ? "All correct! 🎉" : "";
  const followUp =
    mode === "smart"
      ? `<button class="btn primary big" data-action="restart" data-mode="smart">Another smart round</button>`
      : mode === "scan"
        ? `<button class="btn big" data-action="restart" data-mode="scan">Start full scan over</button>`
        : "";
  return `
    <div class="summary">
      <header class="study-top">
        <button class="icon-btn" data-action="go" data-to="set" aria-label="Close">✕</button>
        <div class="study-meta"><span class="mode-name">${MODE_LABEL[mode]}</span></div>
        <button class="icon-btn" data-action="undo" aria-label="Undo" ${undoStack.length ? "" : "disabled"}>${UNDO_ICON}</button>
      </header>
      <h2>${title}</h2>
      ${cheer ? `<p class="cheer">${cheer}</p>` : ""}
      <div class="score">
        <div class="yes"><b>${s.known}</b><span>got it</span></div>
        <div class="no"><b>${s.missed}</b><span>not yet</span></div>
      </div>
      ${
        missed.length
          ? `<h3>Not yet</h3><div class="tiles">${missed.map((c) => tile(c)).join("")}</div>
             <button class="btn primary big" data-action="practice-missed">${
               missed.length === 1 ? "Practice this one again" : `Practice these ${missed.length} again`
             }</button>`
          : ""
      }
      ${followUp}
      <button class="btn link" data-action="go" data-to="set">Back to ${esc(selectionLabel())}</button>
    </div>`;
}

function cardDetailView() {
  const card = cardById(view.id);
  if (!card) return setView();
  const l = listById(card.listId);
  const idx = listCards(card.listId).indexOf(card) + 1;
  const dots = card.history.length
    ? card.history.map((h) => `<i class="hdot ${h ? "yes" : "no"}"></i>`).join("")
    : `<span class="muted">No answers yet</span>`;
  const last = card.lastSeen ? new Date(card.lastSeen).toLocaleDateString() : "never";
  return `
    <header class="top">${backBtn("set")}
      <h1>${esc(l?.name || "")} <small>#${idx}</small></h1><span class="icon-btn"></span></header>
    <div class="detail">
      <div class="detail-face">${cardFace(card.text, "small-face")}${speakButton(card)}</div>
      <div class="level-tag ${core.level(card)}">${LEVEL_LABEL[core.level(card)]}</div>
      <dl class="stats">
        <div><dt>Seen</dt><dd>${card.seen}</dd></div>
        <div><dt>Got it</dt><dd>${card.correct}</dd></div>
        <div><dt>Success</dt><dd>${pct(core.successRate(card))}</dd></div>
        <div><dt>Last seen</dt><dd>${last}</dd></div>
      </dl>
      <div class="history"><span class="muted small">Recent answers (oldest → newest)</span><div>${dots}</div></div>
      ${backPanel(card)}
      <button class="btn" data-action="reset-card" data-id="${card.id}">Reset stats</button>
      <button class="btn danger" data-action="remove-card" data-id="${card.id}">Remove card</button>
    </div>`;
}

function backPanel(card) {
  const english = core.isEnglishWord(card.text);
  if (!english && !core.hasBackText(card.back) && !view.editBack) {
    return `<button class="btn" data-action="edit-back">Add an explanation</button>`;
  }
  const b = card.back || {};
  if (view.editBack) {
    return `<section class="panel back-panel">
      <span class="label">Back of the card</span>
      <form data-form="back" class="back-form">
        ${Array.from({ length: Math.min(core.MAX_SENSES, Math.max(3, core.backSenses(b).length + 1)) }, (_, i) => i)
          .map((i) => {
            const s = core.backSenses(b)[i] || {};
            return `<fieldset class="sense-edit"><legend>Meaning ${i + 1}${i ? " (optional)" : ""}</legend>
              <input id="back-pos-${i}" maxlength="30" placeholder="Part of speech (noun, verb…)" value="${esc(s.pos || "")}">
              <label>English<textarea id="back-en-${i}" rows="2" maxlength="300">${esc(s.en || "")}</textarea></label>
              <label>Chinese<textarea id="back-zh-${i}" rows="1" maxlength="200" lang="zh-CN">${esc(s.zh || "")}</textarea></label>
            </fieldset>`;
          })
          .join("")}
        <label>Example sentence (for meaning 1)<textarea id="back-example" rows="2" maxlength="300">${esc(b.example || "")}</textarea></label>
        <div class="row"><button class="btn" type="button" data-action="edit-back-cancel">Cancel</button>
          <button class="btn primary" type="submit">Save</button></div>
      </form>
    </section>`;
  }
  const source = b.source === "manual" ? "Written by you" : b.source === "dictionary" ? "From the dictionaries" : b.source === "claude" ? "Written by Claude" : "";
  return `<section class="panel back-panel">
      <span class="label">Back of the card</span>
      ${cardBack(card, { inDetail: true })}
      ${source ? `<p class="muted small">${source}</p>` : ""}
      <div class="row">
        <button class="btn" data-action="edit-back">Edit</button>
        ${english ? `<button class="btn" data-action="explain-card" data-id="${card.id}" ${explaining.has(card.id) ? "disabled" : ""}>${core.hasBackText(card.back) ? "Look up again" : "Look up"}</button>` : ""}
      </div>
    </section>`;
}

/** The set new cards go to: the one picked on the Add screen, else the first chosen set. */
function addTargetId() {
  return view.list && listById(view.list) ? view.list : selectedIds()[0];
}

function addView() {
  if (!state.lists.length) return homeView();
  const split = state.settings.splitChinese;
  const target = addTargetId();
  const options = state.lists
    .map((l) => `<option value="${l.id}"${l.id === target ? " selected" : ""}>${esc(l.name)}</option>`)
    .join("");
  return `
    <header class="top">${backBtn("set")}<h1>Add cards</h1><span class="icon-btn"></span></header>
    <section class="panel">
      <label for="add-list" class="label">Add to card set</label>
      <div class="row">
        <select id="add-list" data-action="pick-list">${options}</select>
        <button class="btn inline" data-action="new-list">＋ New</button>
      </div>
    </section>
    <section class="panel">
      <label for="add-text" class="label">Type or paste</label>
      <textarea id="add-text" rows="4" placeholder="大 小 上 下&#10;cat, dog, ice cream" autocomplete="off" autocapitalize="off"></textarea>
      <button class="btn primary big" data-action="add-text">Add</button>
    </section>
    <section class="panel">
      <span class="label">Import from a file</span>
      <button class="btn big" data-action="pick-file">Choose a .txt / .csv file…</button>
      <p class="muted small">One card per line, or separate cards with commas. Spaces inside a card are kept (“ice cream” is one card); Chinese can also be separated by spaces. Chinese and English can go in the same set. Cards already in the set are skipped, new ones go to the end.</p>
    </section>
    <section class="panel">
      <label class="switch"><input type="checkbox" data-action="toggle-split" ${split ? "checked" : ""}>
        <span>Chinese: one card per character</span></label>
      <p class="muted small">${
        split ? "“大小” becomes two cards: 大 and 小." : "Chinese words stay together: “大小” is one card."
      } Other text is never split.</p>
    </section>`;
}

function settingsView() {
  const st = state.settings;
  const owner = myRole() === "owner";
  const last = state.lastSyncedAt ? new Date(state.lastSyncedAt).toLocaleString() : "not yet";
  return `
    <header class="top">${backBtn("home")}<h1>Settings</h1><span class="icon-btn"></span></header>
    <section class="panel">
      <span class="label">Account: ${esc(state.account.name)}</span>
      <p class="muted small">Signed in as ${esc(user?.email || meta.email)}${owner ? " · owner" : ""}</p>
      <button class="btn" data-action="go" data-to="members">Family members</button>
      <button class="btn" data-action="rename-account">Rename account</button>
      ${meta.accounts.length > 1 ? `<button class="btn" data-action="go" data-to="accounts">Switch account</button>` : ""}
      <button class="btn" data-action="go" data-to="create-account">Create another account</button>
    </section>
    <section class="panel">
      <span class="label">Chinese font</span>
      ${segmented("set-font", FONTS, st.font)}
      <label class="switch"><input type="checkbox" data-action="toggle-grid" ${st.grid ? "checked" : ""}>
        <span>Show 田字格 grid</span></label>
      <div class="preview">${cardFace("学", "small-face")}</div>
    </section>
    <section class="panel">
      <span class="label">Back of the card</span>
      <p class="muted small">English cards flip over during a round to show their meaning. Show:</p>
      <label class="switch"><input type="checkbox" data-action="toggle-back" data-key="backEn" ${st.backEn ? "checked" : ""}>
        <span>English explanation</span></label>
      <label class="switch"><input type="checkbox" data-action="toggle-back" data-key="backZh" ${st.backZh ? "checked" : ""}>
        <span>Chinese meaning 中文</span></label>
      <label class="switch"><input type="checkbox" data-action="toggle-back" data-key="backExample" ${st.backExample ? "checked" : ""}>
        <span>Example sentence</span></label>
      <label class="switch"><input type="checkbox" data-action="toggle-auto-speak" ${st.autoSpeak ? "checked" : ""}>
        <span>Say English words aloud when their card appears</span></label>
      <p class="muted small">Tap 🔊 on a card to hear it any time. Recordings: Merriam-Webster; otherwise the device's own voice.</p>
      ${mwCredit()}
      <p class="muted small">Chinese meanings: ECDICT (MIT license), built into the app.</p>
    </section>
    <section class="panel">
      <span class="label">Sync</span>
      <p class="muted small">Cards and progress are saved on this device and synced to everyone in this account. Last synced: ${esc(last)}.</p>
      <p class="muted small" data-sync-status data-kind="${syncStatus.kind}">${esc(syncLabel())}</p>
      <button class="btn" data-action="sync-now">Sync now</button>
    </section>
    <section class="panel">
      <span class="label">Sign-in</span>
      <p class="muted small">Optional: set a password to sign in on new devices without waiting for a code.</p>
      <button class="btn" data-action="set-password">Set password</button>
      <button class="btn" data-action="sign-out">Sign out of this device</button>
    </section>
    <section class="panel">
      <span class="label">Backup</span>
      <p class="muted small">Download all card sets and progress as a file, or add card sets from a backup file to this account.</p>
      <button class="btn" data-action="export">Export backup</button>
      <button class="btn" data-action="pick-backup">Add from backup…</button>
    </section>
    <section class="panel">
      <span class="label">Start fresh</span>
      <button class="btn" data-action="reset-all-progress">Reset all progress</button>
      <button class="btn danger" data-action="delete-all">Delete all card sets</button>
      ${owner ? `<button class="btn danger" data-action="delete-account">Delete this account</button>` : ""}
    </section>
    <section class="panel">
      <span class="label">App version</span>
      <p class="muted small">${esc(VERSION)}${BUILT ? ` · ${esc(new Date(BUILT).toLocaleString())}` : ""}</p>
      <button class="btn" data-action="check-update">Check for updates</button>
    </section>
    <p class="muted center small">Smart review picks the cards that need practice most: misses come first and come back again within the round; known cards still return now and then for review.</p>`;
}

function membersView() {
  const owner = myRole() === "owner";
  const data = view.data;
  if (!data) {
    if (!view.loading && !view.error) {
      view.loading = true;
      loadMembers();
    }
    return `<header class="top">${backBtn("settings")}<h1>Family members</h1><span class="icon-btn"></span></header>
      <p class="muted">${view.error ? esc(view.error) : "Loading…"}</p>`;
  }
  const people = data.people
    .map(
      (p) => `<li class="member">
        <span><b>${esc(p.email || "Member")}</b>${p.user_id === user.id ? " (you)" : ""}<small>${p.role === "owner" ? "Owner" : "Member"}</small></span>
        ${owner && p.user_id !== user.id ? `<button class="btn link small" data-action="remove-member" data-id="${p.user_id}" data-email="${esc(p.email || "")}">Remove</button>` : ""}
      </li>`,
    )
    .join("");
  const invites = data.invites
    .map(
      (i) => `<li class="member"><span><b>${esc(i.email)}</b><small>Invited · waiting for them to sign in</small></span>
        <span class="member-actions">
          <button class="btn link small" data-action="resend-invite" data-email="${esc(i.email)}">Resend</button>
          <button class="btn link small" data-action="cancel-invite" data-email="${esc(i.email)}">Cancel</button>
        </span></li>`,
    )
    .join("");
  return `
    <header class="top">${backBtn("settings")}<h1>Family members</h1><span class="icon-btn"></span></header>
    <p class="muted small">Everyone here sees and edits ${esc(state.account.name)}'s card sets and progress.</p>
    <ul class="member-list">${people}${invites}</ul>
    ${
      owner
        ? `<section class="panel">
            <span class="label">Invite a family member</span>
            <form data-form="invite" class="row">
              <input id="invite-email" type="email" autocomplete="off" placeholder="Their email" required>
              <button class="btn inline primary" type="submit">Invite</button>
            </form>
            <p class="muted small">We email them a link to Peekaboo. They sign in with that email and the account appears for them.</p>
          </section>`
        : `<section class="panel"><button class="btn danger" data-action="leave-account">Leave this account</button></section>`
    }`;
}

async function loadMembers() {
  const id = accountId();
  try {
    const data = await remote.members(id);
    if (view.name === "members" && accountId() === id) {
      view.data = data;
      view.loading = false;
      render();
    }
  } catch (err) {
    if (view.name === "members") {
      view.error = remote.explain(err);
      view.loading = false;
      render();
    }
  }
}

function accountsView() {
  const rows = meta.accounts
    .map(
      (a) => `<button class="set-row${a.id === state.account.id ? " on" : ""}" data-action="switch-account" data-id="${a.id}">
        <span class="set-main"><span class="set-name">${esc(a.name)}</span>
        <span class="set-count">${a.role === "owner" ? "Owner" : "Member"}${a.id === state.account.id ? " · open" : ""}</span></span>
      </button>`,
    )
    .join("");
  return `<header class="top">${backBtn("home")}<h1>Accounts</h1><span class="icon-btn"></span></header>
    <div class="set-list">${rows}</div>
    <button class="btn" data-action="go" data-to="create-account">＋ Create another account</button>`;
}

const VIEWS = {
  loading: loadingView,
  setup: setupView,
  error: errorView,
  signin: signinView,
  "create-account": createAccountView,
  home: homeView,
  set: setView,
  study: studyView,
  card: cardDetailView,
  add: addView,
  settings: settingsView,
  members: membersView,
  accounts: accountsView,
};

function render() {
  if (NEEDS_ACCOUNT.has(view.name) && !state) view = { name: "loading" };
  if (state) document.body.dataset.font = state.settings.font;
  app.className = `view-${view.name}`;
  app.innerHTML = (VIEWS[view.name] || homeView)();
}

// ---------- actions ----------

function startSession(mode, { fresh = false } = {}) {
  const list = studyCards();
  if (!list.length) return;
  if (fresh || !activeSession(mode)) {
    const session =
      mode === "scan"
        ? core.createSession("scan", list.map((c) => c.id))
        : core.createSmartSession(list, roundLength());
    setSession(mode, session);
  }
  undoStack = [];
  save();
  keepAwake();
  go("study", { mode });
  autoSpeakCurrent();
}

function mark(ok) {
  const mode = view.mode;
  const key = selKey();
  const session = getSession(mode, key);
  if (!session || core.sessionDone(session)) return;
  undoStack.push({ key, mode, session, cards: state.cards, outbox: state.outbox, selectedListIds: state.selectedListIds });
  if (undoStack.length > 50) undoStack.shift();
  view.flipped = false;
  view.moreSenses = false;
  const next = core.answer(session, state.cards, ok);
  setSession(mode, next.session, key);
  state.cards = next.cards;
  if (next.recorded) queue({ reviews: [sync.reviewRow(next.recorded, accountId())] });
  if (navigator.vibrate) navigator.vibrate(ok ? 15 : [20, 40, 20]);
  save();
  render();
  autoSpeakCurrent();
}

/** "Say words aloud" setting: speak the card now showing (called from a tap, so iOS allows it). */
function autoSpeakCurrent() {
  if (!state?.settings.autoSpeak || view.name !== "study") return;
  const session = getSession(view.mode);
  const item = session && !core.sessionDone(session) ? session.queue[session.pos] : null;
  if (item) sayWord(cardById(item.id));
}

function undo() {
  const snap = undoStack.pop();
  if (!snap) return;
  state.selectedListIds = snap.selectedListIds;
  setSession(snap.mode, snap.session, snap.key);
  state.cards = snap.cards;
  // Drop the undone answer if it hasn't been sent (answers are held while the round is open).
  const keep = new Set(snap.outbox.reviews.map((r) => r.id));
  state.outbox = { ...state.outbox, reviews: state.outbox.reviews.filter((r) => keep.has(r.id)) };
  view = { name: "study", mode: snap.mode };
  save();
  render();
}

function addToList(items, source, listId) {
  if (!items.length) {
    toast("Nothing to add — the text was empty.");
    return false;
  }
  const res = core.addItems(state.cards, items, listId);
  const added = res.cards.slice(state.cards.length);
  state.cards = res.cards;
  queueCards(added);
  commit();
  explainCards(added); // English words get their explanation in the background
  const dup = res.duplicates.length ? ` · ${res.duplicates.length} already there` : "";
  toast(`Added ${res.added.length} to “${listById(listId).name}”${dup}`);
  return true;
}

// ---------- explanations (back of English cards) ----------
// Chinese meaning: ECDICT, bundled with the app. English explanation + example:
// Merriam-Webster's School Dictionary through the explain-cards function.
// Saved on the card and synced, so each card is looked up once.
const explaining = new Set(); // card ids with a lookup in flight
const explainTried = new Set(); // card ids already looked up this launch
let autoExplainOff = false; // after a failure, stop filling in by itself until the app restarts
let lastAutoExplain = 0;

/**
 * An English card whose explanation hasn't been looked up — or was looked up before
 * cards showed several meanings (no senses list), so it's refreshed once. Hand-written
 * explanations never are.
 */
const needsLookup = (c) =>
  core.isEnglishWord(c.text) &&
  (!c.back || (c.back.source === "dictionary" && (!c.back.checked || (c.back.v || 1) < core.BACK_FORMAT)));

async function explainCards(cards, { overwrite = false, manual = false } = {}) {
  const todo = cards.filter(
    (c) => core.isEnglishWord(c.text) && (overwrite || (needsLookup(c) && !explainTried.has(c.id))) && !explaining.has(c.id),
  );
  if (!todo.length || !state) return;
  const id = accountId();
  const dict = await explain.loadZhDict();
  for (let i = 0; i < todo.length; i += 40) {
    const chunk = todo.slice(i, i + 40);
    chunk.forEach((c) => {
      explaining.add(c.id);
      explainTried.add(c.id);
    });
    if (["card", "study"].includes(view.name)) render();
    let english = null;
    let format = core.BACK_FORMAT;
    let failure = null;
    try {
      if (remote.configured) {
        const reply = await remote.explainCards(chunk);
        english = new Map(reply.results.map((r) => [r.id, r]));
        // An older dictionary function (before recordings) mustn't mark cards as done.
        format = Math.min(core.BACK_FORMAT, reply.format);
      }
    } catch (err) {
      failure = err;
    }
    chunk.forEach((c) => explaining.delete(c.id));
    if (!state || accountId() !== id) return;
    const now = Date.now();
    const changed = [];
    for (const c of chunk) {
      const card = cardById(c.id);
      if (!card) continue;
      if (!overwrite && card.back && !needsLookup(card)) continue; // filled meanwhile, or written by hand
      if (!english && core.hasBackText(card.back)) continue; // lookup failed: keep what the card already has
      const r = english?.get(card.id);
      const fromMW = Array.isArray(r?.senses) ? r.senses : r?.en ? [{ pos: "", en: r.en }] : [];
      const senses = fromMW.length
        ? explain.withChinese(dict, card.text, fromMW.slice(0, core.MAX_SENSES))
        : explain.chineseOnlySenses(dict, card.text);
      const back = core.cleanBack({
        senses,
        example: r?.example || "",
        audio: r?.audio || "",
        source: "dictionary",
        checked: !!english, // English looked up (found or not) — don't ask again
        v: format,
        updated_at: new Date(now).toISOString(),
      });
      if (back) changed.push({ ...card, back, updatedAt: now }); // includes "nothing found" markers
    }
    if (changed.length) {
      const byId = new Map(changed.map((c) => [c.id, c]));
      state.cards = state.cards.map((c) => byId.get(c.id) || c);
      queueCards(changed);
      save();
      scheduleSync();
    }
    if (failure) {
      console.warn("English explanations failed", failure);
      autoExplainOff = true;
      if (manual) toast(`Couldn't get the English explanation: ${remote.explain(failure)}`);
    } else if (manual) {
      toast(changed.some((c) => core.hasBackText(c.back)) ? "Explanation updated" : "The dictionaries don't have this word");
    }
    if (state && view.name !== "add") render();
    if (failure) break;
  }
}

/** Fill in explanations not yet looked up (e.g. added before this feature, or on another device). */
function autoExplain() {
  if (!state || autoExplainOff || !navigator.onLine || Date.now() - lastAutoExplain < 60_000) return;
  const missing = state.cards.filter((c) => needsLookup(c) && !explaining.has(c.id) && !explainTried.has(c.id)).slice(0, 120);
  if (!missing.length) return;
  lastAutoExplain = Date.now();
  explainCards(missing);
}

function removeCard(id) {
  const index = state.cards.findIndex((c) => c.id === id);
  if (index < 0) return;
  const card = state.cards[index];
  state.cards = state.cards.filter((c) => c.id !== id);
  queueCards([{ ...card, updatedAt: Date.now() }], Date.now());
  commit();
  toast(`Removed “${card.text}”`, {
    label: "Undo",
    run() {
      if (!state || !listById(card.listId) || cardById(card.id)) return;
      const back = { ...card, updatedAt: Date.now() + 1 };
      state.cards = [...state.cards.slice(0, index), back, ...state.cards.slice(index)];
      queueCards([back]);
      commit();
    },
  });
}

function createList(name) {
  const l = core.newList(name);
  state.lists = [...state.lists, l];
  queueSets([l]);
  return l;
}

function deleteList(id) {
  const now = Date.now();
  const l = listById(id);
  queueSets([{ ...l, updatedAt: now }], now);
  queueCards(listCards(id).map((c) => ({ ...c, updatedAt: now })), now);
  state.cards = state.cards.filter((c) => c.listId !== id);
  state.lists = state.lists.filter((x) => x.id !== id);
  for (const key of Object.keys(state.sessions)) if (key.split("+").includes(id)) delete state.sessions[key];
  setSelection(state.selectedListIds.filter((x) => x !== id));
  return l;
}

function resetCards(predicate) {
  const now = Date.now();
  const changed = [];
  state.cards = state.cards.map((c) => {
    if (!predicate(c)) return c;
    const r = core.resetStats(c, now);
    changed.push(r);
    return r;
  });
  queueCards(changed);
}

/** Decode a text file: UTF-8, UTF-16 (BOM) or GBK (common for Chinese Windows files). */
async function readTextFile(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder("utf-16le").decode(buf);
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder("utf-16be").decode(buf);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    try {
      return new TextDecoder("gbk").decode(buf);
    } catch {
      return new TextDecoder("utf-8").decode(buf);
    }
  }
}

async function exportBackup() {
  const json = core.exportData(state);
  const name = `peekaboo-${state.account.name.replace(/[^\p{L}\p{N}]+/gu, "-")}-${new Date().toISOString().slice(0, 10)}.json`;
  const file = new File([json], name, { type: "application/json" });
  try {
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: name });
      return;
    }
  } catch (err) {
    if (err?.name === "AbortError") return;
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function loadSample() {
  try {
    const res = await fetch("./sample/characters.txt");
    const l = createList("Sample 汉字");
    setSelection([l.id]);
    if (addToList(core.parseItems(await res.text(), { splitChinese: true }), "sample", l.id)) go("set");
  } catch {
    toast("Could not load the sample.");
  }
}

/**
 * Email the invitation; if that fails, offer the share sheet with the same
 * message so the owner can send it themselves.
 */
async function emailInvite(email) {
  try {
    await remote.sendInviteEmail(accountId(), email);
    toast(`Invitation emailed to ${email}`);
  } catch (err) {
    console.warn("invitation email failed", err);
    const link = location.origin + location.pathname;
    const text = `I added you to ${state.account.name}'s flash cards on Peekaboo. Open ${link} and sign in with ${email}.`;
    try {
      if (navigator.share) {
        toast("Couldn't email the invitation — send this message instead");
        await navigator.share({ text });
      } else {
        await navigator.clipboard?.writeText(text);
        toast("Couldn't email the invitation — message copied, send it to them");
      }
    } catch {
      toast(`Invite saved, but the email failed: ${remote.explain(err)}`);
    }
  }
}

/** Run an async server action with a busy screen-lock and a readable error. */
async function attempt(fn, button) {
  if (button) button.disabled = true;
  try {
    return await fn();
  } catch (err) {
    toast(remote.explain(err));
    return undefined;
  } finally {
    if (button && document.body.contains(button)) button.disabled = false;
  }
}

app.addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target.dataset.form;
  const btn = e.target.querySelector("button[type=submit]");
  const val = (id) => document.getElementById(id)?.value.trim() || "";
  if (form === "send-code") {
    const email = val("email").toLowerCase();
    const ok = await attempt(() => remote.sendCode(email).then(() => true), btn);
    if (ok) go("signin", { step: "code", email });
  } else if (form === "verify-code") {
    const u = await attempt(() => remote.verifyCode(view.email, val("otp")), btn);
    if (u) await afterSignIn(u);
  } else if (form === "password") {
    const u = await attempt(() => remote.signInWithPassword(val("email").toLowerCase(), document.getElementById("password").value), btn);
    if (u) await afterSignIn(u);
  } else if (form === "create-account") {
    const id = await attempt(() => remote.createAccount(val("acc-name"), val("acc-code")), btn);
    if (id) {
      meta.currentAccountId = id;
      await attempt(() => refreshAccounts({ open: true }));
    }
  } else if (form === "back") {
    const card = cardById(view.id);
    if (!card) return;
    const now = Date.now();
    const field = (id) => document.getElementById(id)?.value || "";
    const back = core.cleanBack({
      senses: Array.from({ length: core.MAX_SENSES }, (_, i) => ({ pos: field(`back-pos-${i}`), en: field(`back-en-${i}`), zh: field(`back-zh-${i}`) })),
      example: field("back-example"),
      source: "manual",
      updated_at: new Date(now).toISOString(),
    });
    const updated = { ...card, back, updatedAt: now };
    state.cards = state.cards.map((c) => (c.id === card.id ? updated : c));
    queueCards([updated]);
    view.editBack = false;
    commit();
    toast(back ? "Saved" : "Explanation removed");
  } else if (form === "invite") {
    const email = val("invite-email").toLowerCase();
    const ok = await attempt(() => remote.invite(accountId(), email).then(() => true), btn);
    if (ok) {
      view.data = null;
      view.loading = false;
      render();
      await emailInvite(email);
    }
  }
});

app.addEventListener("click", async (e) => {
  const el = e.target.closest("[data-action]");
  if (!el || el.disabled || el.tagName === "SELECT") return;
  const { action } = el.dataset;
  switch (action) {
    case "noop":
      break;
    case "flip":
      view.flipped = !view.flipped;
      render();
      break;
    case "speak":
      sayWord(cardById(el.dataset.id));
      break;
    case "more-senses":
      view.moreSenses = !view.moreSenses;
      render();
      break;
    case "edit-back":
      view.editBack = true;
      render();
      break;
    case "edit-back-cancel":
      view.editBack = false;
      render();
      break;
    case "explain-card": {
      const card = cardById(el.dataset.id);
      if (card) explainCards([card], { overwrite: true, manual: true });
      break;
    }
    case "check-update":
      el.disabled = true;
      await checkForUpdate({ manual: true });
      if (document.body.contains(el)) el.disabled = false;
      break;
    case "go":
      go(el.dataset.to);
      break;
    case "retry-boot":
      go("loading");
      boot();
      break;
    case "signin-step":
      go("signin", { step: el.dataset.step, email: view.email });
      break;
    case "send-code-again":
      if (await attempt(() => remote.sendCode(view.email).then(() => true), el)) toast("New code sent");
      break;
    case "check-invites":
      go("loading");
      await refreshAccounts({ open: true });
      if (!state) toast("No invite for this email yet");
      break;
    case "sign-out":
      await signOutHere();
      break;
    case "sync-now":
      if (syncStatus.kind === "error" && syncStatus.message) toast(syncStatus.message);
      runSync();
      break;
    case "switch-account": {
      const acc = meta.accounts.find((a) => a.id === el.dataset.id);
      if (acc && acc.id !== state.account.id) {
        await runSync();
        openAccount(acc);
      } else go("home");
      break;
    }
    case "rename-account": {
      const name = prompt("Account name", state.account.name);
      if (!name || !name.trim()) break;
      state.account = { ...state.account, name: name.trim().slice(0, 50) };
      meta.accounts = meta.accounts.map((a) => (a.id === state.account.id ? { ...a, name: state.account.name } : a));
      store.saveMeta(meta);
      queueAccount();
      commit();
      break;
    }
    case "delete-account": {
      const name = state.account.name;
      const typed = prompt(`This deletes ${name}'s account, card sets and progress for everyone in it. Type the name to confirm:`);
      if (typed == null || typed.trim() !== name) break;
      const id = accountId();
      if ((await attempt(() => remote.deleteAccount(id).then(() => true))) !== true) break;
      localStorage.removeItem(`peekaboo-account-${id}`);
      state = null;
      meta.currentAccountId = null;
      store.saveMeta(meta);
      go("loading");
      await refreshAccounts({ open: true });
      break;
    }
    case "set-password": {
      const pw = prompt("New password (at least 8 characters)");
      if (pw == null) break;
      if (pw.length < 8) {
        toast("Use at least 8 characters");
        break;
      }
      if (await attempt(() => remote.setPassword(pw).then(() => true), el)) toast("Password set");
      break;
    }
    case "remove-member": {
      if (!confirm(`Remove ${el.dataset.email || "this member"} from ${state.account.name}?`)) break;
      if (await attempt(() => remote.removeMember(accountId(), el.dataset.id).then(() => true), el)) {
        view.data = null;
        view.loading = false;
        render();
      }
      break;
    }
    case "resend-invite":
      el.disabled = true;
      await emailInvite(el.dataset.email);
      if (document.body.contains(el)) el.disabled = false;
      break;
    case "cancel-invite":
      if (await attempt(() => remote.cancelInvite(accountId(), el.dataset.email).then(() => true), el)) {
        view.data = null;
        view.loading = false;
        render();
      }
      break;
    case "leave-account": {
      if (!confirm(`Leave ${state.account.name}? You'll need a new invite to come back.`)) break;
      const id = accountId();
      if ((await attempt(() => remote.removeMember(id, user.id).then(() => true), el)) !== true) break;
      localStorage.removeItem(`peekaboo-account-${id}`);
      state = null;
      meta.currentAccountId = null;
      go("loading");
      await refreshAccounts({ open: true });
      break;
    }
    case "go-add":
      go("add", { list: selectedIds()[0] });
      break;
    case "open-set":
      setSelection([el.dataset.id]);
      save();
      go("set");
      break;
    case "open-card":
      go("card", { id: el.dataset.id });
      break;
    case "select-start":
      go("home", { select: true, picked: [] });
      break;
    case "select-cancel":
      go("home");
      break;
    case "pick-set": {
      const picked = new Set(view.picked);
      picked.has(el.dataset.id) ? picked.delete(el.dataset.id) : picked.add(el.dataset.id);
      view.picked = [...picked];
      render();
      break;
    }
    case "pick-all":
      view.picked = view.picked.length === state.lists.length ? [] : state.lists.map((l) => l.id);
      render();
      break;
    case "study-picked":
      setSelection(view.picked);
      save();
      go("set");
      break;
    case "toggle-edit":
      view.edit = !view.edit;
      render();
      break;
    case "start":
      startSession(el.dataset.mode);
      break;
    case "restart":
      startSession(el.dataset.mode, { fresh: true });
      break;
    case "mark":
      mark(el.dataset.ok === "1");
      break;
    case "undo":
      undo();
      break;
    case "finish": {
      const s = getSession(view.mode);
      if (s) {
        setSession(view.mode, core.finishSession(s));
        save();
        render();
      }
      break;
    }
    case "practice-missed": {
      const ids = core.summarize(getSession(view.mode)).missedIds.filter((id) => cardById(id));
      setSession("practice", core.createSession("practice", ids, { record: false }));
      undoStack = [];
      save();
      go("study", { mode: "practice" });
      break;
    }
    case "remove-card": {
      const fromCard = view.name === "card";
      removeCard(el.dataset.id);
      if (fromCard) go("set");
      break;
    }
    case "add-text": {
      const ta = document.getElementById("add-text");
      const items = core.parseItems(ta.value, { splitChinese: state.settings.splitChinese });
      if (addToList(items, "text", addTargetId())) document.getElementById("add-text").value = "";
      break;
    }
    case "pick-file":
      fileTarget = { listId: addTargetId() };
      textFileInput.click();
      break;
    case "pick-backup":
      backupFileInput.click();
      break;
    case "sample":
      loadSample();
      break;
    case "new-list": {
      const name = prompt("Name for the new card set", "");
      if (name == null) break;
      const l = createList(name);
      setSelection([l.id]);
      commit();
      go("add", { list: l.id });
      break;
    }
    case "new-list-file":
      fileTarget = { newList: true };
      textFileInput.click();
      break;
    case "rename-list": {
      const l = listById(el.dataset.id);
      const name = l && prompt("Rename card set", l.name);
      if (!name || !name.trim()) break;
      const renamed = { ...l, name: core.cleanName(name), updatedAt: Date.now() };
      state.lists = state.lists.map((x) => (x.id === l.id ? renamed : x));
      queueSets([renamed]);
      commit();
      break;
    }
    case "delete-list": {
      const l = listById(el.dataset.id);
      const n = listCards(l.id).length;
      if (!confirm(`Delete the card set “${l.name}” and its ${plural(n, "card")}? This cannot be undone.`)) break;
      deleteList(l.id);
      commit();
      go("home");
      toast(`Deleted “${l.name}”`);
      break;
    }
    case "set-font":
      state.settings.font = el.dataset.value;
      queueAccount();
      commit();
      break;
    case "export":
      exportBackup();
      break;
    case "reset-card":
      resetCards((c) => c.id === el.dataset.id);
      commit();
      toast("Stats reset");
      break;
    case "reset-progress": {
      const label = selectionLabel();
      if (confirm(`Reset progress for every card in ${label}? The cards stay.`)) {
        const ids = new Set(selectedIds());
        resetCards((c) => ids.has(c.listId));
        delete state.sessions[selKey()];
        commit();
        toast("Progress reset");
      }
      break;
    }
    case "reset-all-progress":
      if (confirm(`Reset progress for every card in ${state.account.name}'s account? The cards stay.`)) {
        resetCards(() => true);
        state.sessions = {};
        commit();
        toast("All progress reset");
      }
      break;
    case "delete-all":
      if (confirm(`Delete ALL card sets and progress in ${state.account.name}'s account, for everyone in it?`)) {
        for (const l of [...state.lists]) deleteList(l.id);
        undoStack = [];
        commit();
        go("home");
      }
      break;
  }
});

app.addEventListener("input", (e) => {
  if (e.target.dataset?.action !== "round-slider") return;
  const len = lengthFromSlider(e.target.value);
  const label = lengthLabel(len);
  const out = document.querySelector("[data-round-label]");
  if (out) out.textContent = label;
  e.target.setAttribute("aria-valuetext", label);
  const sub = document.querySelector(".mode-card.smart .mode-sub");
  if (sub && !activeSession("smart")) sub.textContent = len === 0 ? "Endless" : label;
});

app.addEventListener("change", (e) => {
  const { action } = e.target.dataset || {};
  if (action === "round-slider") {
    state.settings.smartLength = lengthFromSlider(e.target.value);
    queueAccount();
    save(); // no re-render: the slider and labels already show the value
    scheduleSync();
    return;
  }
  if (action === "toggle-split") {
    const typed = document.getElementById("add-text")?.value || "";
    state.settings.splitChinese = e.target.checked;
    queueAccount();
    commit();
    const ta = document.getElementById("add-text");
    if (ta) ta.value = typed;
  } else if (action === "toggle-auto-speak") {
    state.settings.autoSpeak = e.target.checked;
    queueAccount();
    save();
    scheduleSync();
  } else if (action === "toggle-back") {
    state.settings[e.target.dataset.key] = e.target.checked;
    queueAccount();
    save();
    scheduleSync();
  } else if (action === "toggle-grid") {
    state.settings.grid = e.target.checked;
    queueAccount();
    commit();
  } else if (action === "pick-list") {
    view.list = e.target.value;
  }
});

textFileInput.addEventListener("change", async () => {
  const file = textFileInput.files[0];
  const target = fileTarget || (view.name === "add" ? { listId: addTargetId() } : null);
  textFileInput.value = "";
  fileTarget = null;
  if (!file || !target || !state) return;
  const items = core.parseItems(await readTextFile(file), { splitChinese: state.settings.splitChinese });
  if (!items.length) {
    toast("Nothing to add — the file was empty.");
    return;
  }
  const listId = target.newList ? createList(file.name.replace(/\.[^.]+$/, "")).id : target.listId;
  setSelection([listId]);
  if (addToList(items, file.name, listId)) go("set");
});

backupFileInput.addEventListener("change", async () => {
  const file = backupFileInput.files[0];
  backupFileInput.value = "";
  if (!file || !state) return;
  try {
    const data = core.parseBackup(await file.text());
    const summary = `${plural(data.lists.length, "card set")}, ${plural(data.cards.length, "card")}`;
    if (!confirm(`Add ${summary} from the backup to ${state.account.name}'s account?`)) return;
    state = sync.adoptLists(state, data, { freshIds: true });
    undoStack = [];
    commit();
    toast(`Added ${summary}`);
    go("home");
  } catch (err) {
    toast(err.message);
  }
});

document.addEventListener("keydown", (e) => {
  if (view.name !== "study" || e.target.matches("textarea, input, select")) return;
  if (e.key === "ArrowRight" || e.key === "Enter") mark(true);
  else if (e.key === "ArrowLeft") mark(false);
  else if (e.key === "Backspace" || e.key === "z") undo();
});

// ---------- updates ----------
// A home-screen app on iOS is usually resumed, not restarted, so it would keep
// running old code after a deploy. On every resume (and every 30 minutes) compare
// this code's version with the live one, and if there's a newer one ask whether
// to update now. "Later" hides the question until the next version.
async function liveVersion() {
  try {
    const res = await fetch(`./version.json?t=${Date.now()}`, { cache: "no-store" });
    return res.ok ? (await res.json()).version || null : null;
  } catch {
    return null; // offline: nothing to compare
  }
}

let declinedVersion = null;

function showUpdateDialog(live) {
  if (document.getElementById("update-dialog")) return;
  const box = document.createElement("div");
  box.id = "update-dialog";
  box.innerHTML = `<div class="dialog-card" role="dialog" aria-modal="true" aria-labelledby="update-title">
      <h2 id="update-title">New version available</h2>
      <p>Update Peekaboo to get the latest changes. Your cards and progress are safe.</p>
      ${view.name === "study" ? `<p class="muted small">Updating restarts the app; tap Continue afterwards to pick up your round.</p>` : ""}
      <div class="dialog-actions">
        <button class="btn" data-update="later">Later</button>
        <button class="btn primary" data-update="now">Update</button>
      </div>
    </div>`;
  box.addEventListener("click", (e) => {
    const choice = e.target.closest("[data-update]")?.dataset.update;
    if (choice === "now") location.reload();
    else if (choice === "later") {
      declinedVersion = live;
      box.remove();
    }
  });
  document.body.appendChild(box);
  box.querySelector('[data-update="now"]').focus();
}

async function checkForUpdate({ manual = false } = {}) {
  if (VERSION === "dev") {
    if (manual) toast("Local copy — no version to compare");
    return;
  }
  const live = await liveVersion();
  if (!live || live === VERSION) {
    if (manual) toast(live ? "You have the latest version" : "Can't check right now — are you offline?");
    return;
  }
  if (manual) location.reload();
  else if (live !== declinedVersion) showUpdateDialog(live);
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    if (view.name === "study") keepAwake();
    scheduleSync(0);
    checkForUpdate();
  } else if (state && sync.outboxSize(state.outbox)) {
    runSync({ includeAnswers: true }); // leaving the app: send everything now
  }
});
window.addEventListener("online", () => scheduleSync(0));
window.addEventListener("offline", () => {
  syncStatus = { kind: "offline" };
  showSyncStatus();
});
setInterval(() => {
  if (document.visibilityState === "visible" && view.name !== "study") scheduleSync(0);
}, 60_000);
setInterval(() => document.visibilityState === "visible" && checkForUpdate(), 30 * 60_000);
setTimeout(() => checkForUpdate(), 5_000); // also shortly after start

if ("serviceWorker" in navigator && location.protocol !== "file:") {
  navigator.serviceWorker.register("./sw.js").catch((err) => console.warn("SW registration failed", err));
}
store.requestPersistence();
if (remote.configured) remote.onSignedOut(() => state && forgetDevice());
render();
boot().catch((err) => go("error", { message: remote.explain(err) }));
