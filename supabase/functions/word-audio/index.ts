// word-audio: relay a Merriam-Webster pronunciation recording to the app.
//
// Merriam-Webster's audio server sends no CORS headers, so a page can only play its
// files through an <audio> element — which on iPhone shows up in Now Playing. This
// relay lets the app fetch the file and play it with the Web Audio API instead.
//
//   GET /functions/v1/word-audio?u=<recording URL saved on the card>
//
// Only Merriam-Webster pronunciation URLs, only for signed-in users; nothing is stored.
import { createClient } from "npm:@supabase/supabase-js@2.119.0";

const MW_AUDIO = /^https:\/\/media\.merriam-webster\.com\/audio\/prons\/en\/us\/mp3\/[a-z0-9]+\/[A-Za-z0-9_]{1,40}\.mp3$/;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};
const fail = (status: number, error: string) =>
  new Response(JSON.stringify({ error }), { status, headers: { ...CORS, "Content-Type": "application/json" } });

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
  if (req.method !== "GET") return fail(405, "GET only");

  const target = new URL(req.url).searchParams.get("u") ?? "";
  if (!MW_AUDIO.test(target)) return fail(400, "Not a Merriam-Webster pronunciation recording.");

  const auth = req.headers.get("Authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return fail(401, "Not signed in.");
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, apiKey(req), {
    global: { headers: { Authorization: auth } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await sb.auth.getUser(auth.slice("Bearer ".length));
  if (error || !data.user) return fail(401, "Not signed in.");

  const res = await fetch(target);
  if (!res.ok) return fail(res.status === 404 ? 404 : 502, `Merriam-Webster answered ${res.status}`);
  return new Response(res.body, {
    status: 200,
    headers: { ...CORS, "Content-Type": "audio/mpeg", "Cache-Control": "private, max-age=86400" },
  });
});
