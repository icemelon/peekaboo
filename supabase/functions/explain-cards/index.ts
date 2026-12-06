// explain-cards: write the back of English flash cards with Claude.
//
// Input:  { cards: [{ id, text }] }   (English words/phrases, up to MAX_CARDS)
// Output: { results: [{ id, back: { en, zh, example } }] }
// The app stores the results on its cards and syncs them like any other edit.
//
// Only signed-in members of an account may call it (keeps strangers off the API key).
//
// Secrets (Supabase → Edge Functions → Secrets):
//   ANTHROPIC_API_KEY   required
//   EXPLAIN_MODEL       optional — default "claude-haiku-5-5"
import Anthropic from "npm:@anthropic-ai/sdk@1.12.0";
import { zodOutputFormat } from "npm:@anthropic-ai/sdk@1.12.0/helpers/zod";
import { z } from "npm:zod@4.6.7";
import { createClient } from "npm:@supabase/supabase-js@2.119.0";

const MODEL = Deno.env.get("EXPLAIN_MODEL") ?? "claude-haiku-5-5";
const MAX_CARDS = 40;
const MAX_TEXT = 60;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const SYSTEM = `You write the back of flash cards for a young child (about 5 to 8 years old) who is learning English and also speaks Chinese.

For each card you get a number and an English word or short phrase. Return, for every card:
- en: a simple English definition a young child understands — at most 12 words, everyday words only, no dictionary jargon, don't start with "a word for".
- zh: the meaning in Simplified Chinese — the common translation a Chinese-speaking child would know; if the word has two very common meanings, give both separated by "；".
- example: one short, cheerful example sentence using the word — at most 10 words.

If a card is not an English word or phrase (for example numbers, math like "7 + 5", or random letters), return empty strings for it.
Return one item per card, with the same number.`;

const Explanations = z.object({
  items: z.array(
    z.object({
      index: z.number().int(),
      en: z.string(),
      zh: z.string(),
      example: z.string(),
    }),
  ),
});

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

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return reply(405, { error: "POST only" });

  const auth = req.headers.get("Authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return reply(401, { error: "Not signed in." });
  if (!Deno.env.get("ANTHROPIC_API_KEY")) return reply(500, { error: "Explanations aren't set up (ANTHROPIC_API_KEY missing)." });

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

  const anthropic = new Anthropic();
  const list = cards.map((c, i) => `${i + 1}. ${c.text}`).join("\n");
  try {
    const response = await anthropic.messages.parse({
      model: MODEL,
      max_tokens: 8000,
      output_config: { effort: "low", format: zodOutputFormat(Explanations) },
      system: SYSTEM,
      messages: [{ role: "user", content: `Cards:\n${list}` }],
    });
    if (response.stop_reason === "refusal") {
      return reply(422, { error: "Claude declined to explain these cards." });
    }
    const parsed = response.parsed_output;
    if (!parsed) return reply(502, { error: "Claude's answer couldn't be read." });
    const results = [];
    for (const item of parsed.items) {
      const card = cards[item.index - 1];
      if (!card) continue;
      const back = { en: item.en.trim(), zh: item.zh.trim(), example: item.example.trim() };
      if (!back.en && !back.zh) continue; // not an English word — leave the back empty
      results.push({ id: card.id, back });
    }
    return reply(200, { results, model: MODEL });
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) return reply(429, { error: "Too many requests — try again in a minute." });
    if (err instanceof Anthropic.AuthenticationError) return reply(500, { error: "The Anthropic API key isn't valid." });
    if (err instanceof Anthropic.APIConnectionError) return reply(502, { error: "Couldn't reach Claude — try again." });
    if (err instanceof Anthropic.APIError) {
      console.error("Claude API error", err.status, err.message);
      return reply(502, { error: `Claude is unavailable right now (${err.status ?? "error"}).` });
    }
    console.error("explain-cards failed", err);
    return reply(500, { error: "Couldn't make explanations." });
  }
});
