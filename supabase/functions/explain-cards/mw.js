// Reading Merriam-Webster dictionary JSON (School sd4, Elementary sd2… share the format). Plain JS so the
// Edge Function (Deno) and the Node unit tests can both import it.
//
// A found word is an array of entry objects; a word that isn't found comes back
// as an array of suggestion strings. Text fields carry markup tokens such as
// {bc}, {it}…{/it}, {wi}…{/wi}, {sx|word||}, {ldquo}/{rdquo}.

const words = (s) => s.trim().split(/\s+/).filter(Boolean);

/** Merriam-Webster markup → plain text. */
export function cleanMarkup(text) {
  return String(text ?? "")
    .replace(/\{ldquo\}/g, "“")
    .replace(/\{rdquo\}/g, "”")
    .replace(/\{dx\}.*?\{\/dx\}/g, "") // "see also …" cross-references
    .replace(/\{(?:sx|a_link|d_link|i_link|et_link|mat|dxt|ds)\|([^|}]*)[^}]*\}/g, "$1") // keep the linked word
    .replace(/\{(?:bc|gloss|p_br)\}/g, " ")
    .replace(/\{\/?[a-z_]+\}/g, "") // {it} {/it} {b} {wi} {phrase} {inf} {sup} {sc} …
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** The entries for this exact word (one per part of speech, usually), skipping offensive ones. */
export function pickEntries(entries, word) {
  if (!Array.isArray(entries)) return [];
  const w = word.trim().toLowerCase();
  const safe = entries.filter((e) => e && typeof e === "object" && e.meta && !e.meta.offensive);
  const head = (e) => String(e.meta.id || "").split(":")[0].toLowerCase();
  const exact = safe.filter((e) => head(e) === w);
  if (exact.length) return exact;
  return safe.filter((e) => (e.meta.stems || []).some((s) => String(s).toLowerCase() === w));
}

/** The first matching entry, or null. */
export const pickEntry = (entries, word) => pickEntries(entries, word)[0] || null;

/** Every sense's dt array in the entry, in order (walks sseq / pseq nesting). */
function senses(entry) {
  const out = [];
  const walk = (node) => {
    if (!Array.isArray(node)) return;
    if ((node[0] === "sense" || node[0] === "sdsense") && node[1]?.dt) out.push(node[1].dt);
    else node.forEach(walk);
  };
  for (const d of entry.def || []) walk(d.sseq);
  return out;
}

const sentence = (s) => {
  const t = s.charAt(0).toUpperCase() + s.slice(1);
  return /[.!?”]$/.test(t) ? t : `${t}.`;
};

/** An entry's definitions: its short definitions, else the text of each sense. */
function definitions(entry) {
  const list = Array.isArray(entry.shortdef) && entry.shortdef.length
    ? entry.shortdef
    : senses(entry).map((dt) => dt.find((x) => x?.[0] === "text")?.[1]);
  return list.map(cleanMarkup).filter((d) => words(d).length >= 2); // not one-word synonyms ("schoolhouse")
}

/** The first illustration sentence in the entry (its first sense preferred). */
function firstExample(entry) {
  for (const dt of senses(entry)) {
    for (const item of dt) {
      const list = item?.[0] === "vis" ? item[1] : item?.[0] === "vimw" ? [item[1]] : [];
      const t = list.map((v) => cleanMarkup(v?.t)).find((s) => words(s).length >= 3);
      if (t) return sentence(t);
    }
  }
  return "";
}

/**
 * The recording for an audio name, per Merriam-Webster's JSON documentation (section 2.6):
 * subdirectory "bix" / "gg" for names starting so, "number" for a digit or punctuation,
 * otherwise the first letter. "" for a missing or odd name.
 */
export function audioUrl(audio) {
  const a = String(audio ?? "");
  if (!/^[A-Za-z0-9_]+$/.test(a)) return "";
  const sub = a.startsWith("bix") ? "bix" : a.startsWith("gg") ? "gg" : /^[0-9_]/.test(a) ? "number" : a[0].toLowerCase();
  return `https://media.merriam-webster.com/audio/prons/en/us/mp3/${sub}/${a}.mp3`;
}

/** The headword's first recording in an entry (hwi.prs[].sound.audio). */
const entryAudio = (entry) => audioUrl((entry?.hwi?.prs || []).find((p) => p?.sound?.audio)?.sound.audio);

export const MAX_SENSES = 8; // the card shows 3, the rest behind "More meanings"

/**
 * Up to MAX_SENSES meanings for a word from a Merriam-Webster dictionary response,
 * or null when the dictionary doesn't have it:
 *   { senses: [{ pos, en }], example, en, audio }   (audio: recording URL or "")
 * Senses go round the entries (usually one per part of speech) — the main meaning
 * of each first, then each entry's next meanings — so "light" gives noun,
 * adjective, verb. The example belongs to the first sense's entry; en is the
 * first sense (for app versions that show only one meaning).
 */
export function explainFromEntries(entries, word) {
  const picked = pickEntries(entries, word).map((e) => ({ entry: e, defs: definitions(e) })).filter((x) => x.defs.length);
  if (!picked.length) return null;
  const out = [];
  const seen = new Set();
  for (let round = 0; out.length < MAX_SENSES && picked.some((x) => x.defs.length > round); round++) {
    for (const { entry, defs } of picked) {
      if (out.length >= MAX_SENSES) break;
      const en = defs[round] && sentence(defs[round]);
      if (!en || seen.has(en.toLowerCase())) continue;
      seen.add(en.toLowerCase());
      out.push({ pos: String(entry.fl || "").trim().slice(0, 30), en, entry });
    }
  }
  const example = firstExample(out[0].entry);
  const audio = entryAudio(out[0].entry) || picked.map((x) => entryAudio(x.entry)).find(Boolean) || "";
  const result = out.map(({ pos, en }) => ({ pos, en }));
  return { senses: result, example, en: result[0].en, audio };
}
