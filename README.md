# Peekaboo

Flash cards for kids, made for an iPhone: Chinese characters, English words, sums, anything.
It is a small installable web app (PWA): no App Store, no account, works offline,
and all data stays on the phone.

## Features

- **One big thing per card.** Chinese (up to 4 characters) is drawn on a 田字格
  practice grid in a 楷书 font (LXGW WenKai, open-source; 宋体 / 黑体 in Settings).
  Anything else — English words, phrases, “7 + 5” — is shown as large text sized to fit.
- **Card sets**: the home screen lists them; make as many as you like (“Week 12”,
  “Spelling test”, …), each can mix Chinese and English. Tap a set to open its page:
  study buttons, its cards, add / rename / delete. **Study several** on the home screen
  ticks multiple sets (or all) to study together; full scan then goes set by set, and smart
  review picks from all of them. A session in progress is remembered per combination.
- **Mark each card** Got it / Not yet. Mis-tapped? ↶ undoes it.
- **Full scan**: every card, in the original order. Resumes where you stopped.
  At the end you can practise just the missed ones.
- **Smart review**: set the round length with the slider under the buttons — 10 to 100 cards
  (default 20), or slide all the way right for **∞ Endless**:
  - the cards that need practice most come first; a short set repeats its weakest cards
    to fill the round (never the same card twice in a row);
  - a miss comes back after at least 20 other cards (up to 2 more times; these don't count toward
    the round length) — in a shorter round, or near its end, it waits for "Practice these again"
    and the next round instead;
  - Endless picks each next card live until you tap **Finish round**;
  - well-known cards still come back now and then, more as days pass.
- **Back of English cards**: tap an English word during a round to flip it and see its top three
  meanings — each with its part of speech, English explanation and Chinese meaning (matched by
  part of speech) — plus an example sentence for the first; **More meanings** opens the rest
  (up to eight) (choose which in Settings → Back of
  the card). English + example: **Merriam-Webster's School Dictionary** (grades 9–11; offensive
  entries skipped) via the Edge Function `explain-cards`; Chinese: **ECDICT**, bundled with the
  app (`dict/ecdict-zh.json`, works offline). Looked up once when the card is added, saved in the
  database (`cards.back`) and synced — never re-asked when you flip. Edit it, or look it up
  again, on the card's page. The Merriam-Webster logo is shown with its definitions, as its API
  terms require.
- **Audio for English words**: tap 🔊 on a card (front, back or its page) to hear it — Merriam-
  Webster's recording when the dictionary has one, otherwise the device's own English voice
  (also used offline). Recordings are fetched through the `word-audio` relay function (their
  server sends no CORS headers) and played with Web Audio, so they don't appear in the iPhone's
  Now Playing; nothing is stored. Settings → "Say English words aloud when
  their card appears" plays it automatically during rounds.
- **Import a file** (.txt / .csv, UTF-8 or GBK) into any set, or as a new set named
  after the file — or **type/paste** cards in the app. Duplicates within a set are skipped;
  new cards go to the end.
- **Remove cards**: tap **Edit** on a set's page and tap ✕ on a card (with Undo), or open a
  card and tap **Remove card**. A card's page also shows its stats and can reset them.
- **Backup / restore** of all card sets as a JSON file (save it to Files or iCloud Drive).

## Card list files

One card per line, or separate cards with commas (also `，` `、` `;` or tabs):

```
cat
dog, sun, moon
ice cream
7 + 5
```

- Spaces inside a card are kept: `ice cream` is one card.
- Chinese can also be separated by spaces: `大 小 上 下` is four cards.
- “Chinese: one card per character” (on by default, in the Add screen) splits Chinese
  words into characters: `大小` → `大`, `小`. Turn it off to keep Chinese words together.
  Other text is never split.

See `sample/characters.txt` and `sample/english-words.txt`. A file exported from Excel as CSV works too.

## Put it on the iPhone

The app is deployed to **GitHub Pages** by `.github/workflows/pages.yml` on every push to
`main` (it runs the tests first). `js/config.js` is not in git: the workflow writes it from
two repository secrets.

```sh
cd ~/repo/haichen/peekaboo
gh repo create peekaboo --public --source . --push
gh secret set SUPABASE_URL                 # paste https://<ref>.supabase.co
gh secret set SUPABASE_PUBLISHABLE_KEY     # paste sb_publishable_…  (never the secret key)
gh api -X POST repos/{owner}/peekaboo/pages -f build_type=workflow
gh workflow run pages.yml                  # or just push to main
# a minute later: https://<your-github-username>.github.io/peekaboo/
```

The secrets keep the values out of the repo and its history. They are still visible in the
deployed site's files (every browser needs them) — that's expected for these two values;
row-level security protects the data.

Then on the iPhone:

1. Open the URL in **Safari**.
2. Share button → **Add to Home Screen**.
3. Open it from the home-screen icon and sign in.

## Accounts and sync

- **One account per child.** Creating one needs an **invite code** that you generate on the
  server (see below). The creator is the account's **owner**.
- **Sign-in** is by a 6-digit code sent to your email (a sign-in *link* would open Safari
  instead of the home-screen app). Optionally set a password in Settings. A device stays
  signed in until you sign out.
- **Family members:** the owner invites them by email (Settings → Family members); they get
  an invitation email, sign in with that email and the account appears. Everyone in the account sees and edits
  the same card sets and progress. Members can leave; the owner can remove them.
- **Sync:** the device's copy is the working copy (works offline); changes go to the server
  when online — after edits, when leaving a study round, when switching away from the app.
  Each answer is stored separately, so answers from two devices used offline both count.
  Card set / card edits: latest edit wins; deletions sync too. Rounds in progress stay on
  the device. Signing out removes the account's data from that device (not from the server).
- Cards saved on a device before accounts existed are added to the first account opened there.

### Server setup (Supabase, once)

1. Create a project at supabase.com (free tier is fine).
2. Connect the repo in Supabase (**Project Settings → Integrations → GitHub**), with
   **Supabase directory** `.`, **production branch** `main`, and **Deploy to production** on.
   Every push to `main` then applies new files in `supabase/migrations/` (only new ones).
   To change the schema, add a new migration file — never edit or delete one that has run.
3. **Authentication → Email Templates**: in **Magic Link** and **Confirm signup**, use the
   body of `supabase/templates/code.html` (it shows `{{ .Token }}`, the 6-digit code).
4. Set the **Project URL** and **publishable key** as the repository secrets above
   (never the `service_role` / secret key). For local development:
   `cp js/config.example.js js/config.js` and fill it in (that file is git-ignored).
5. Make invite codes in the SQL editor:
   ```sql
   select * from public.generate_signup_codes(1, 'our family');            -- one code, one use
   select * from public.generate_signup_codes(3, 'cousins', 1, now() + interval '30 days');
   select code, note, uses, max_uses, expires_at from public.signup_codes;  -- what's been used
   ```

6. **Invitation emails** (Edge Function `supabase/functions/send-invite`, deployed by the
   GitHub integration): add the secret **`RESEND_API_KEY`** under Supabase → Edge Functions →
   Secrets (a Resend key with sending access for your domain). Without it, inviting still
   works and the app offers the share sheet instead. Optional secrets: `INVITE_FROM`, `APP_URL`.
7. **English explanations** (Edge Function `supabase/functions/explain-cards`): register at
   dictionaryapi.com (free for non-commercial use, 1,000 lookups/day per key), request the
   **School Dictionary**, and add its key as the secret **`MW_SCHOOL_KEY`** under
   Supabase → Edge Functions → Secrets (the older name `MW_ELEMENTARY_KEY` works too). For a
   different Merriam-Webster dictionary, also set `MW_REFERENCE` (`sd3` Intermediate, `sd2`
   Elementary). Without it, English cards still get their Chinese
   meaning. To rebuild the Chinese dictionary: `python3 tools/build_zh_dict.py ecdict.csv`.
8. **Email templates on new free-tier projects** can't be changed in the dashboard; set them
   with `zsh tools/set_email_templates.sh <project-ref>` (needs a Supabase access token).

Free-tier notes: a project with no activity for ~7 days is paused (the app keeps working on
the device; click **Resume** in the dashboard to sync again). The built-in email sender allows
only a few emails per hour — fine for a family; add your own SMTP if you hit it.

## How “smart” decides

`js/core.js` has all the logic. Per card it keeps the last 20 answers.

- **Mastery** = recency-weighted success rate with a 1-right/1-wrong prior
  (newest answer weight 1, each older one ×0.8). New = 0.5, one miss ≈ 0.33,
  three right in a row ≈ 0.77.
- **Level**: weak < 0.5 ≤ learning < 0.75 ≤ strong.
- **Priority** = 0.15 + 10·(1 − mastery)² + 2 if never seen + up to 3·mastery for
  days since last seen (0.25/day). A 10/20 round is a weighted random sample (by priority)
  without replacement, ordered highest priority first; if the set is smaller than the
  round, the rest is filled by live picks. Live picks (also used by Endless) weight by
  priority, ×0.3 once got right in this round, ÷(1 + times shown), and skip the last 3 cards.
- Only the first answer for a card in a round counts toward its stats;
  repeats inside a round and “practice missed” rounds are practice only.

## Develop

No build step. The only runtime dependency, supabase-js 2.119.0 (MIT), is bundled in
`js/vendor/supabase.js`; the 楷 font comes from jsDelivr and is cached offline.

```sh
npm run serve      # http://localhost:8765
npm test           # unit tests: js/core.js (cards, rounds) and js/sync.js (merging)
python3 tools/make_icons.py   # regenerate icons (Pillow)
```

Local server for testing (Docker): `supabase start` runs a private copy with the migration
applied (API on port 55321, test mailbox on 55324 — sign-in codes show up there).
Point your local `js/config.js` at it for testing (API `http://127.0.0.1:55321`, key from
`supabase status`).

Code map: `core.js` cards/rounds/scheduling · `sync.js` outbox + merging (pure) ·
`remote.js` all Supabase calls · `store.js` on-device storage · `app.js` screens.

Updates: the service worker is "fresh when online" — with a connection the app loads the
latest files from the server; offline, or if the server takes over 3 s, it opens from the saved
copy. Because iOS usually *resumes* a home-screen app instead of restarting it, the app also
compares its version (`js/version.js`, written at deploy) with the live `version.json` on every
resume and every 30 minutes, and offers an **Update** dialog when there's a newer one.
Settings shows the running version and has **Check for updates**.
