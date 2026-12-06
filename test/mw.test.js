import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanMarkup, pickEntry, explainFromEntries, audioUrl } from "../supabase/functions/explain-cards/mw.js";

// Shaped like the Elementary Dictionary sample in Merriam-Webster's JSON documentation.
const school = [
  {
    meta: { id: "school:1", src: "sd2", stems: ["school", "schools"], offensive: false },
    hwi: { hw: "school" },
    fl: "noun",
    def: [
      {
        sseq: [
          [["sense", { sn: "1", dt: [["text", "{bc}a place for teaching and learning"], ["vis", [{ t: "You'll be late for {it}school{/it}." }]]] }]],
          [["sense", { sn: "2", dt: [["text", "{bc}{sx|schoolhouse||}"]] }]],
        ],
      },
    ],
    shortdef: ["a place for teaching and learning", "schoolhouse"],
  },
  { meta: { id: "school:2", stems: ["school"], offensive: false }, fl: "noun", shortdef: ["a large number of fish swimming together"] },
];

test("cleanMarkup strips Merriam-Webster tokens", () => {
  assert.equal(cleanMarkup("{bc}a place for {it}teaching{/it} and learning"), "a place for teaching and learning");
  assert.equal(cleanMarkup("{bc}{sx|schoolhouse||}"), "schoolhouse");
  assert.equal(cleanMarkup("{ldquo}Hi{rdquo} she said {dx}see also {dxt|act:2||6}{/dx}"), "“Hi” she said");
  assert.equal(cleanMarkup("the {wi}cat{/wi} , purring"), "the cat, purring");
});

test("meanings go round the entries; one-word synonyms are skipped; example from the first", () => {
  assert.deepEqual(explainFromEntries(school, "school"), {
    senses: [
      { pos: "noun", en: "A place for teaching and learning." },
      { pos: "noun", en: "A large number of fish swimming together." },
    ],
    example: "You'll be late for school.",
    en: "A place for teaching and learning.",
    audio: "",
  });
});

const entry = (id, fl, shortdef) => ({ meta: { id, stems: [id.split(":")[0]], offensive: false }, fl, shortdef });
test("meanings go round the parts of speech first (light: noun, adjective, verb, adverb, …)", () => {
  const light = [
    entry("light:1", "noun", ["the bright form of energy that lets us see", "something that gives light"]),
    entry("light:2", "adjective", ["having little weight", "not dark"]),
    entry("light:3", "verb", ["to set fire to"]),
    entry("light:4", "adverb", ["with little baggage"]),
    entry("lighthouse", "noun", ["a tower with a powerful light"]),
  ];
  const r = explainFromEntries(light, "light");
  assert.deepEqual(r.senses.map((x) => x.pos), ["noun", "adjective", "verb", "adverb", "noun", "adjective"]);
  assert.equal(r.senses[2].en, "To set fire to.");
  const run = [entry("run:1", "verb", ["to go faster than a walk", "to go away quickly", "to take part in a race", "to operate"])];
  assert.equal(explainFromEntries(run, "run").senses.length, 4, "a single entry gives all its short definitions");
  const many = Array.from({ length: 12 }, (_, i) => entry(`big:${i + 1}`, "noun", [`meaning number ${i + 1}`]));
  assert.equal(explainFromEntries(many, "big").senses.length, 8, "at most eight meanings");
});

test("words the dictionary doesn't have (a suggestion list) give null", () => {
  assert.equal(explainFromEntries(["schol", "scholl"], "schoo"), null);
  assert.equal(explainFromEntries([], "zzqx"), null);
  assert.equal(explainFromEntries(null, "zzqx"), null);
});

test("offensive entries are never used", () => {
  const entries = [
    { meta: { id: "word:1", offensive: true }, shortdef: ["something rude"] },
    { meta: { id: "word:2", offensive: false }, shortdef: ["something kind"] },
  ];
  assert.equal(pickEntry(entries, "word").meta.id, "word:2");
  assert.equal(explainFromEntries([entries[0]], "word"), null);
});

test("matches by stem when the headword differs (plurals, phrases)", () => {
  const entries = [{ meta: { id: "mouse", stems: ["mouse", "mice"], offensive: false }, shortdef: ["a small furry animal"] }];
  assert.deepEqual(explainFromEntries(entries, "mice").senses, [{ pos: "", en: "A small furry animal." }]);
  assert.equal(explainFromEntries([{ meta: { id: "house", stems: ["house"] }, shortdef: ["a home"] }], "mice"), null);
});

test("recording URLs follow Merriam-Webster's documented rules", () => {
  // The two examples in their JSON documentation (section 2.6):
  assert.equal(audioUrl("pajama02"), "https://media.merriam-webster.com/audio/prons/en/us/mp3/p/pajama02.mp3");
  assert.equal(audioUrl("3d000001"), "https://media.merriam-webster.com/audio/prons/en/us/mp3/number/3d000001.mp3");
  assert.match(audioUrl("bixapple"), /\/mp3\/bix\/bixapple\.mp3$/);
  assert.match(audioUrl("ggfoo001"), /\/mp3\/gg\/ggfoo001\.mp3$/);
  assert.match(audioUrl("_under01"), /\/mp3\/number\/_under01\.mp3$/);
  assert.equal(audioUrl("../evil"), "");
  assert.equal(audioUrl(undefined), "");
});

test("a lookup carries the headword's recording", () => {
  const withAudio = [{ ...school[0], hwi: { hw: "school", prs: [{ mw: "ˈskül", sound: { audio: "school01" } }] } }];
  assert.equal(explainFromEntries(withAudio, "school").audio, "https://media.merriam-webster.com/audio/prons/en/us/mp3/s/school01.mp3");
});
