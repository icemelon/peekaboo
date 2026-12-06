// Everything that talks to Supabase: sign-in, accounts, members/invites, and
// pushing / pulling changes. The merge logic itself lives in sync.js.
import { newestSynced } from "./sync.js";

// js/config.js is not in git (see config.example.js); without it the app shows a setup screen.
const { SUPABASE_URL = "", SUPABASE_PUBLISHABLE_KEY = "" } = await import("./config.js").catch(() => ({}));

export const configured = Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY);

// supabase-js comes from js/vendor/supabase.js (loaded by index.html as window.supabase).
const { createClient } = globalThis.supabase;

export const sb = configured
  ? createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: "peekaboo-auth" },
    })
  : null;

const PAGE = 1000; // PostgREST returns at most this many rows per request
const CHUNK = 200; // rows per upsert / ids per "in" filter
const OVERLAP_MS = 60_000; // re-read the last minute on each pull, so a row committed late is not missed

function check({ data, error }) {
  if (error) throw error;
  return data;
}

function chunks(arr, n = CHUNK) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

async function pageAll(build) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const data = check(await build().range(from, from + PAGE - 1));
    rows.push(...data);
    if (data.length < PAGE) return rows;
  }
}

/** A readable message for errors shown to the user. */
export function explain(err) {
  const msg = String(err?.message || err || "");
  if (/fetch|network|Load failed/i.test(msg)) return "No connection — try again when online.";
  if (/invalid or used invite code/i.test(msg)) return "That invite code isn't valid (or was already used).";
  if (/expired|invalid.*(otp|token)|Token has expired/i.test(msg)) return "That code is wrong or has expired. Ask for a new one.";
  if (/rate limit|too many|security purposes/i.test(msg)) return "Too many tries — please wait a minute and try again.";
  if (/Invalid login credentials/i.test(msg)) return "Wrong email or password.";
  if (/duplicate key|already exists/i.test(msg)) return "That's already there.";
  return msg || "Something went wrong.";
}

// ---------- sign-in ----------

export async function getUser() {
  const { data } = await sb.auth.getSession();
  return data.session?.user || null;
}

export function onSignedOut(callback) {
  sb.auth.onAuthStateChange((event) => {
    if (event === "SIGNED_OUT") callback();
  });
}

export async function sendCode(email) {
  check(await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: true } }));
}

export async function verifyCode(email, token) {
  return check(await sb.auth.verifyOtp({ email, token, type: "email" })).user;
}

export async function signInWithPassword(email, password) {
  return check(await sb.auth.signInWithPassword({ email, password })).user;
}

export async function setPassword(password) {
  check(await sb.auth.updateUser({ password }));
}

export async function signOut() {
  await sb.auth.signOut({ scope: "local" });
}

// ---------- accounts ----------

/** Join any accounts that invited this email, then list the accounts this login can open. */
export async function myAccounts() {
  check(await sb.rpc("accept_invites"));
  const user = await getUser();
  const rows = check(
    await sb.from("account_members").select("role, accounts (id, name, created_at)").eq("user_id", user.id),
  );
  return rows
    .filter((r) => r.accounts)
    .map((r) => ({ id: r.accounts.id, name: r.accounts.name, role: r.role, createdAt: r.accounts.created_at }))
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
}

export async function createAccount(name, inviteCode) {
  return check(await sb.rpc("create_account", { name, invite_code: inviteCode }));
}

export async function deleteAccount(id) {
  check(await sb.from("accounts").delete().eq("id", id));
}

// ---------- members & invites ----------

export async function members(accountId) {
  const [people, invites] = await Promise.all([
    sb.from("account_members").select("user_id, email, role, joined_at").eq("account_id", accountId).order("joined_at"),
    sb.from("account_invites").select("email, created_at").eq("account_id", accountId).order("created_at"),
  ]);
  // Only the owner can see invites; for members that query just returns nothing.
  return { people: check(people), invites: invites.error ? [] : invites.data };
}

export async function invite(accountId, email) {
  check(await sb.from("account_invites").insert({ account_id: accountId, email: email.trim().toLowerCase() }));
}

/** Call an Edge Function; throws with the function's own error message when it fails. */
async function callFunction(name, body) {
  const { data, error } = await sb.functions.invoke(name, { body });
  if (!error) return data;
  let message = error.message;
  try {
    const details = await error.context?.json?.();
    if (details?.error) message = details.error;
  } catch {
    /* keep the generic message */
  }
  throw new Error(message);
}

/**
 * A Merriam-Webster recording as bytes, through the word-audio relay (their server sends
 * no CORS headers, and playing it with Web Audio keeps it out of the iPhone's Now Playing).
 */
export async function fetchRecording(url) {
  const { data } = await sb.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("Not signed in.");
  const res = await fetch(`${SUPABASE_URL}/functions/v1/word-audio?u=${encodeURIComponent(url)}`, {
    headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Recording unavailable (${res.status})`);
  return res.arrayBuffer();
}

/** Email the invitation (Edge Function "send-invite"; owner only). */
export async function sendInviteEmail(accountId, email) {
  await callFunction("send-invite", { account_id: accountId, email });
}

/** English explanations from Merriam-Webster (Edge Function "explain-cards"): [{ id, found, senses, example, en }]. */
export async function explainCards(cards) {
  const data = await callFunction("explain-cards", { cards: cards.map((c) => ({ id: c.id, text: c.text })) });
  return { results: data?.results || [], format: Number(data?.format) || 3 };
}

export async function cancelInvite(accountId, email) {
  check(await sb.from("account_invites").delete().eq("account_id", accountId).eq("email", email));
}

export async function removeMember(accountId, userId) {
  check(await sb.from("account_members").delete().eq("account_id", accountId).eq("user_id", userId));
}

// ---------- sync ----------

/** Send everything in the outbox. Sets before cards before answers (each refers to the one before). */
export async function push(state) {
  const { outbox, account } = state;
  for (const part of chunks(Object.values(outbox.sets))) check(await sb.from("card_sets").upsert(part, { onConflict: "id" }));
  for (const part of chunks(Object.values(outbox.cards))) check(await sb.from("cards").upsert(part, { onConflict: "id" }));
  for (const part of chunks(outbox.reviews)) {
    check(await sb.from("reviews").upsert(part, { onConflict: "id", ignoreDuplicates: true }));
  }
  if (outbox.account) {
    check(
      await sb
        .from("accounts")
        .update({ name: account.name, settings: state.settings, updated_at: new Date(account.updatedAt).toISOString() })
        .eq("id", account.id),
    );
  }
}

/** Everything that changed on the server since `cursor` (or everything, on a new device). */
export async function pull(accountId, cursor) {
  const since = cursor ? new Date(Date.parse(cursor) - OVERLAP_MS).toISOString() : null;
  const changed = (table, cols = "*") => () => {
    let q = sb.from(table).select(cols).eq("account_id", accountId);
    if (since) q = q.gt("synced_at", since);
    return q.order("synced_at").order("id");
  };
  const [sets, cards, answers, account] = await Promise.all([
    pageAll(changed("card_sets")),
    pageAll(changed("cards")),
    pageAll(changed("reviews", "id, card_id, synced_at")),
    sb.from("accounts").select("id, name, settings, updated_at").eq("id", accountId).single().then(check),
  ]);
  // Fresh stats for every card that changed or got new answers.
  const statsFor = [...new Set([...cards.filter((c) => !c.deleted_at).map((c) => c.id), ...answers.map((a) => a.card_id)])];
  const stats = [];
  for (const ids of chunks(statsFor)) stats.push(...check(await sb.from("card_stats").select("*").in("card_id", ids)));
  return { sets, cards, stats, statsFor, account, cursor: newestSynced(cursor, sets, cards, answers) };
}
