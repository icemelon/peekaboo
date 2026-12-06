// Chinese meanings for English cards, from ECDICT (MIT license — see dict/ECDICT-LICENSE),
// bundled with the app as dict/ecdict-zh.json (built by tools/build_zh_dict.py): no
// network, no key. English explanations come from Merriam-Webster's Elementary
// Dictionary via the explain-cards Edge Function (see remote.js).

let dictPromise = null;

/** The word → Chinese meaning map (loaded once, then cached for offline use by the service worker). */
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

/** The Chinese meaning of an English word or phrase ("" if the dictionary doesn't have it). */
export function zhFromDict(dict, text) {
  const w = String(text).trim().toLowerCase().replace(/\s+/g, " ").replace(/[.!?]+$/, "");
  return (dict && dict[w]) || "";
}
