import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanMarkup, pickEntry, explainFromEntries } from "../supabase/functions/explain-cards/mw.js";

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

test("the first matching entry gives the definition and an example sentence", () => {
  assert.deepEqual(explainFromEntries(school, "school"), {
    en: "A place for teaching and learning.",
    example: "You'll be late for school.",
  });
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
  assert.equal(explainFromEntries(entries, "mice").en, "A small furry animal.");
  assert.equal(explainFromEntries([{ meta: { id: "house", stems: ["house"] }, shortdef: ["a home"] }], "mice"), null);
});
