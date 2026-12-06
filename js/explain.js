// Chinese meanings for English cards, from ECDICT (MIT license — see dict/ECDICT-LICENSE),
// bundled with the app as dict/ecdict-zh.json (built by tools/build_zh_dict.py): no
// network, no key. English explanations come from Merriam-Webster's Elementary
// Dictionary via the explain-cards Edge Function (see remote.js).
//
// File format, per word: "n:光；光亮|a:轻的|v:点燃" (meaning per part of speech, most
// common first), or "=light" for a form of another word (lights → light).

let dictPromise = null;

/** The word → meanings map (loaded once, then cached for offline use by the service worker). */
export function loadZhDict({ fetchFn = fetch } = {}) {
  if (!dictPromise) {
    dictPromise = fetchFn("./dict/ecdict-zh.json")
      .then((res) => (res.ok ? res.json() : {}))
      .catch(() => {
        dictPromise = null; // try again next time
        return {};
      });
  }
  return dictPromise;
}

const POS_NAME = { n: "noun", v: "verb", a: "adjective", r: "adverb", p: "preposition", o: "pronoun", c: "conjunction", i: "interjection", m: "number", x: "" };

/** Merriam-Webster's part-of-speech label ("noun", "plural noun", "adverb"…) → the file's code. */
export function posCode(label) {
  const l = String(label || "").toLowerCase();
  if (l.includes("adverb")) return "r";
  if (l.includes("adjective")) return "a";
  if (l.includes("pronoun")) return "o";
  if (l.includes("noun")) return "n";
  if (l.includes("verb")) return "v";
  if (l.includes("preposition")) return "p";
  if (l.includes("conjunction")) return "c";
  if (l.includes("interjection")) return "i";
  return "";
}

/** [{ code, zh }] for a word, most common first ([] if the dictionary doesn't have it). */
export function meaningsFromDict(dict, text) {
  let w = String(text).trim().toLowerCase().replace(/\s+/g, " ").replace(/[.!?]+$/, "");
  let raw = dict && dict[w];
  if (typeof raw === "string" && raw.startsWith("=")) raw = dict[raw.slice(1)];
  if (typeof raw !== "string") return [];
  return raw.split("|").map((part) => {
    const i = part.indexOf(":");
    return { code: part.slice(0, i), zh: part.slice(i + 1) };
  });
}

/** The most common Chinese meaning of an English word or phrase ("" if not in the dictionary). */
export const zhFromDict = (dict, text) => meaningsFromDict(dict, text)[0]?.zh || "";

/**
 * Add Chinese to each English sense by part of speech: the first sense of each part
 * of speech gets that part's meaning (the dictionaries don't link individual senses,
 * so a second sense with the same part of speech gets none rather than a guess).
 * The first sense falls back to the word's most common meaning.
 */
export function withChinese(dict, text, senses) {
  const meanings = meaningsFromDict(dict, text);
  const byCode = new Map(meanings.map((m) => [m.code, m.zh]));
  const used = new Set();
  return senses.map((s, i) => {
    const code = posCode(s.pos);
    let zh = "";
    if (code && byCode.has(code) && !used.has(code)) {
      zh = byCode.get(code);
      used.add(code);
    } else if (i === 0 && meanings.length) {
      zh = meanings[0].zh;
      used.add(meanings[0].code);
    }
    return { ...s, zh };
  });
}

/** A Chinese-only back (when the English dictionary is unavailable): the most common meaning. */
export function chineseOnlySenses(dict, text) {
  const m = meaningsFromDict(dict, text)[0];
  return m ? [{ pos: POS_NAME[m.code] ?? "", en: "", zh: m.zh }] : [];
}
