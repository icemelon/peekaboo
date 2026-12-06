// explain-cards: English explanations for flash cards from a Merriam-Webster
// dictionary — the School Dictionary (grades 9–11) by default. (Chinese meanings
// come from the ECDICT file bundled with the app, not from here.)
//
// Input:  { cards: [{ id, text }] }   (English words/phrases, up to MAX_CARDS)
// Output: { results: [{ id, found, senses?: [{ pos, en }], example?, en?, audio? }] }  (up to 8 senses;
//          audio: the word's Merriam-Webster recording URL, played from their server)
// The app saves the results on its cards and syncs them, so each word is looked
// up once. Only signed-in members of an account may call it (protects the key's
// free 1,000-lookups-a-day allowance).
//
// Secrets (Supabase → Edge Functions → Secrets):
//   MW_SCHOOL_KEY       required — a free key from dictionaryapi.com for the dictionary below
//                       (MW_ELEMENTARY_KEY is read too, the earlier name of this secret)
//   MW_REFERENCE        optional — which dictionary the key is for: sd4 School (default),
//                       sd3 Intermediate, sd2 Elementary
//   MW_API_BASE         optional — only for local testing against a fake endpoint
import { createClient } from "npm:@supabase/supabase-js@2.119.0";
import { explainFromEntries } from "./mw.js";

const MW_BASE = Deno.env.get("MW_API_BASE") ?? "https://www.dictionaryapi.com/api/v3/references/";
const MW_REFERENCE = (Deno.env.get("MW_REFERENCE") ?? "sd4").trim();
const MW_URL = `${MW_BASE}${encodeURIComponent(MW_REFERENCE)}/json/`;
const MAX_CARDS = 40;
const MAX_TEXT = 60;
const CONCURRENCY = 4;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

/** The key the app called us with (publishable key), else the project's own. */
function apiKey(req: Request): string {
  const fromRequest = req.headers.get("apikey");
  if (fromRequest) return fromRequest;
  const anon = Deno.env.get("SUPABASE_ANON_KEY");
  if (anon) return anon;
  try {
    return Object.values(JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") ?? "{}"))[0] as string;
  } catch {
    return "";
  }
}

class LookupError extends Error {}

/** One word from the dictionary: { senses, example, en } or null if it isn't there. */
async function lookUp(word: string, key: string) {
  const res = await fetch(`${MW_URL}${encodeURIComponent(word.toLowerCase())}?key=${encodeURIComponent(key)}`);
  const body = await res.text();
  if (!res.ok) throw new LookupError(`Merriam-Webster answered ${res.status}`);
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    // A bad or over-limit key answers with plain text, not JSON.
    throw new LookupError(`Merriam-Webster: ${body.slice(0, 120)}`);
  }
  return explainFromEntries(data, word);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return reply(405, { error: "POST only" });

  const auth = req.headers.get("Authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return reply(401, { error: "Not signed in." });
  const key = Deno.env.get("MW_SCHOOL_KEY") || Deno.env.get("MW_ELEMENTARY_KEY");
  if (!key) return reply(500, { error: "English explanations aren't set up (MW_SCHOOL_KEY missing)." });

  let body: { cards?: unknown };
  try {
    body = await req.json();
  } catch {
    return reply(400, { error: "Bad request." });
  }
  const cards = (Array.isArray(body.cards) ? body.cards : [])
    .map((c) => ({ id: String((c as { id?: unknown })?.id ?? ""), text: String((c as { text?: unknown })?.text ?? "").trim() }))
    .filter((c) => c.id && c.text && c.text.length <= MAX_TEXT);
  if (!cards.length) return reply(400, { error: "No cards to explain." });
  if (cards.length > MAX_CARDS) return reply(400, { error: `At most ${MAX_CARDS} cards per request.` });

  // Signed in, and a member of at least one account (row-level security shows only your own memberships).
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, apiKey(req), {
    global: { headers: { Authorization: auth } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userError } = await sb.auth.getUser(auth.slice("Bearer ".length));
  if (userError || !userData.user) return reply(401, { error: "Not signed in." });
  const { data: membership } = await sb.from("account_members").select("account_id").eq("user_id", userData.user.id).limit(1);
  if (!membership?.length) return reply(403, { error: "Join or create an account first." });

  try {
    const results: Record<string, unknown>[] = [];
    for (let i = 0; i < cards.length; i += CONCURRENCY) {
      const batch = cards.slice(i, i + CONCURRENCY);
      const found = await Promise.all(batch.map((c) => lookUp(c.text, key)));
      batch.forEach((c, j) => results.push(found[j] ? { id: c.id, found: true, ...found[j] } : { id: c.id, found: false }));
    }
    // format: what this function returns (4 = with recordings), so the app knows a card is fully looked up.
    return reply(200, { results, format: 4 });
  } catch (err) {
    console.error("explain-cards lookup failed", err);
    const message = err instanceof LookupError ? err.message : "Couldn't reach Merriam-Webster.";
    return reply(502, { error: message });
  }
});
