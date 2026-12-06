import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { zhFromDict, loadZhDict, meaningsFromDict, withChinese, chineseOnlySenses, posCode } from "../js/explain.js";

const dict = JSON.parse(fs.readFileSync(new URL("../dict/ecdict-zh.json", import.meta.url), "utf8"));

test("bundled ECDICT subset gives the everyday Chinese meaning", () => {
  const expected = { apple: "苹果", cat: "猫", moon: "月亮；月球", sun: "太阳", dog: "狗", run: "跑；赛跑", "ice cream": "冰淇淋", butterfly: "蝴蝶", school: "学校" };
  for (const [w, zh] of Object.entries(expected)) assert.equal(zhFromDict(dict, w), zh, w);
});

test("lookups ignore case, extra spaces and end punctuation; inflections map to the base word", () => {
  assert.equal(zhFromDict(dict, "  Apple. "), "苹果");
  assert.equal(zhFromDict(dict, "ice   cream"), "冰淇淋");
  assert.equal(zhFromDict(dict, "apples"), "苹果");
  assert.equal(zhFromDict(dict, "ran"), "跑；赛跑");
  assert.equal(zhFromDict(dict, "zzqx"), "");
});

test("loadZhDict fetches once and retries after a failure", async () => {
  let calls = 0;
  const failing = async () => { calls++; throw new Error("offline"); };
  assert.deepEqual(await loadZhDict({ fetchFn: failing }), {});
  const ok = async () => { calls++; return { ok: true, json: async () => ({ cat: "n:猫" }) }; };
  assert.deepEqual(await loadZhDict({ fetchFn: ok }), { cat: "n:猫" });
  assert.deepEqual(await loadZhDict({ fetchFn: ok }), { cat: "n:猫" });
  assert.equal(calls, 2);
});

test("meanings per part of speech; Chinese follows each English sense's part of speech", () => {
  assert.deepEqual(meaningsFromDict(dict, "light").map((m) => m.code), ["n", "a", "v", "r"]);
  const light = withChinese(dict, "light", [
    { pos: "noun", en: "Light." }, { pos: "adjective", en: "Not heavy." }, { pos: "verb", en: "To set fire to." },
  ]);
  assert.deepEqual(light.map((s) => s.zh), ["光；光亮", "轻的", "点燃"]);
  const run = withChinese(dict, "run", [{ pos: "verb", en: "a" }, { pos: "verb", en: "b" }, { pos: "noun", en: "c" }]);
  assert.deepEqual(run.map((s) => s.zh), ["跑；奔跑", "", "跑；赛跑"], "a second verb gets no guessed Chinese");
  assert.deepEqual(withChinese(dict, "ice cream", [{ pos: "noun", en: "x" }]).map((s) => s.zh), ["冰淇淋"], "first sense falls back");
  assert.deepEqual(withChinese(dict, "zzqx", [{ pos: "noun", en: "x" }]).map((s) => s.zh), [""]);
});

test("part-of-speech labels; Chinese-only backs use the most common meaning", () => {
  assert.deepEqual(["noun", "plural noun", "verb", "adverb", "adjective", "pronoun", "abbreviation"].map(posCode), ["n", "n", "v", "r", "a", "o", ""]);
  assert.deepEqual(chineseOnlySenses(dict, "cat"), [{ pos: "noun", en: "", zh: "猫" }]);
  assert.deepEqual(chineseOnlySenses(dict, "zzqx"), []);
});
