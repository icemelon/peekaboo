// send-invite: email a family member that they've been invited to an account.
//
// Called by the app right after the owner adds an invite (or taps "Resend").
// Only the account's owner can send: row-level security lets only the owner
// read account_invites, so finding the invite row proves both that the caller
// is the owner and that the invite exists.
//
// Secrets (Supabase → Edge Functions → Secrets):
//   RESEND_API_KEY   required — a Resend key with sending access for shenhaichen.com
//   INVITE_FROM      optional — default "Peekaboo <no-reply@shenhaichen.com>"
//   APP_URL          optional — default "https://shenhaichen.com/peekaboo/"
//   RESEND_API_URL   optional — only for local testing against a fake endpoint
import { createClient } from "npm:@supabase/supabase-js@2.119.0";

const APP_URL = Deno.env.get("APP_URL") ?? "https://shenhaichen.com/peekaboo/";
const FROM = Deno.env.get("INVITE_FROM") ?? "Peekaboo <no-reply@shenhaichen.com>";
const RESEND_URL = Deno.env.get("RESEND_API_URL") ?? "https://api.resend.com/emails";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const reply = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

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

export function inviteEmail(accountName: string, inviter: string, to: string) {
  const subject = `You're invited to ${accountName}'s flash cards on Peekaboo`;
  const text = [
    `${inviter} invited you to ${accountName}'s flash cards on Peekaboo.`,
    "",
    `Open ${APP_URL} and sign in with this email address (${to}).`,
    "We'll email you a 6-digit code — no password needed — and the account will be there.",
    "",
    "On an iPhone: open the link in Safari, tap Share → Add to Home Screen.",
  ].join("\n");
  const html = `<h2>You're invited to ${esc(accountName)}'s flash cards</h2>
<p><b>${esc(inviter)}</b> invited you to <b>${esc(accountName)}</b> on Peekaboo.</p>
<p><a href="${esc(APP_URL)}" style="display:inline-block;padding:12px 20px;background:#c8412f;color:#fff;border-radius:10px;text-decoration:none;font-weight:bold">Open Peekaboo</a></p>
<p>Sign in with this email address (<b>${esc(to)}</b>). We'll email you a 6-digit code — no password needed — and the account will be there.</p>
<p style="color:#7d746b">On an iPhone: open the link in Safari, tap Share → Add to Home Screen.</p>`;
  return { subject, text, html };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return reply(405, { error: "POST only" });

  const auth = req.headers.get("Authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return reply(401, { error: "Not signed in." });
  const resendKey = Deno.env.get("RESEND_API_KEY");
  if (!resendKey) return reply(500, { error: "The invitation email isn't set up (RESEND_API_KEY missing)." });

  let body: { account_id?: unknown; email?: unknown };
  try {
    body = await req.json();
  } catch {
    return reply(400, { error: "Bad request." });
  }
  const accountId = String(body.account_id ?? "");
  const email = String(body.email ?? "").trim().toLowerCase();
  if (!accountId || !email.includes("@")) return reply(400, { error: "account_id and email are required." });

  // Act as the caller, so row-level security applies.
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, apiKey(req), {
    global: { headers: { Authorization: auth } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userError } = await sb.auth.getUser(auth.slice("Bearer ".length));
  if (userError || !userData.user) return reply(401, { error: "Not signed in." });

  const { data: invite, error: inviteError } = await sb
    .from("account_invites")
    .select("email")
    .eq("account_id", accountId)
    .eq("email", email)
    .maybeSingle();
  if (inviteError) return reply(500, { error: inviteError.message });
  if (!invite) return reply(403, { error: "No such invite — only the account's owner can send invitations." });

  const { data: account, error: accountError } = await sb.from("accounts").select("name").eq("id", accountId).single();
  if (accountError || !account) return reply(500, { error: accountError?.message ?? "Account not found." });

  const inviter = userData.user.email ?? "A family member";
  const { subject, text, html } = inviteEmail(account.name, inviter, email);
  const res = await fetch(RESEND_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: FROM, to: [email], reply_to: userData.user.email ?? undefined, subject, text, html }),
  });
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 300);
    console.error("Resend refused the invitation", res.status, detail);
    return reply(502, { error: `The email service refused the message (${res.status}).` });
  }
  return reply(200, { sent: true });
});
