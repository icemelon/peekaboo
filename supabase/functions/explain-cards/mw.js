// Reading Merriam-Webster's Elementary Dictionary (sd2) JSON. Plain JS so the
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

/** The entry for this exact word, skipping offensive ones; null if none (or a suggestion list). */
export function pickEntry(entries, word) {
  if (!Array.isArray(entries)) return null;
  const w = word.trim().toLowerCase();
  const safe = entries.filter((e) => e && typeof e === "object" && e.meta && !e.meta.offensive);
  const head = (e) => String(e.meta.id || "").split(":")[0].toLowerCase();
  return (
    safe.find((e) => head(e) === w) ||
    safe.find((e) => (e.meta.stems || []).some((s) => String(s).toLowerCase() === w)) ||
    null
  );
}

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

/**
 * { en, example } for a word from an Elementary Dictionary response, or null
 * when the dictionary doesn't have it. The definition is the entry's first
 * short definition; the example is the first illustration sentence, preferring
 * the first sense (the one the definition describes).
 */
export function explainFromEntries(entries, word) {
  const entry = pickEntry(entries, word);
  if (!entry) return null;
  const dts = senses(entry);
  const firstText = dts.flat().find((x) => x?.[0] === "text")?.[1];
  const en = cleanMarkup(entry.shortdef?.[0] ?? firstText ?? "");
  let example = "";
  for (const dt of dts) {
    for (const item of dt) {
      const list = item?.[0] === "vis" ? item[1] : item?.[0] === "vimw" ? [item[1]] : [];
      const t = list.map((v) => cleanMarkup(v?.t)).find((s) => words(s).length >= 3);
      if (t) {
        example = t;
        break;
      }
    }
    if (example) break;
  }
  if (!en) return null;
  return { en: sentence(en), example: example ? sentence(example) : "" };
}
