import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { zhFromDict, loadZhDict } from "../js/explain.js";

const dict = JSON.parse(fs.readFileSync(new URL("../dict/ecdict-zh.json", import.meta.url), "utf8"));

test("bundled ECDICT subset gives the everyday Chinese meaning", () => {
  const expected = { apple: "苹果", cat: "猫", moon: "月亮", sun: "太阳", dog: "狗", run: "跑", "ice cream": "冰淇淋", butterfly: "蝴蝶", school: "学校" };
  for (const [w, zh] of Object.entries(expected)) assert.equal(zhFromDict(dict, w), zh, w);
});

test("lookups ignore case, extra spaces and end punctuation; inflections map to the base word", () => {
  assert.equal(zhFromDict(dict, "  Apple. "), "苹果");
  assert.equal(zhFromDict(dict, "ice   cream"), "冰淇淋");
  assert.equal(zhFromDict(dict, "apples"), "苹果");
  assert.equal(zhFromDict(dict, "ran"), "跑");
  assert.equal(zhFromDict(dict, "zzqx"), "");
});

test("loadZhDict fetches once and retries after a failure", async () => {
  let calls = 0;
  const failing = async () => { calls++; throw new Error("offline"); };
  assert.deepEqual(await loadZhDict({ fetchFn: failing }), {});
  const ok = async () => { calls++; return { ok: true, json: async () => ({ cat: "猫" }) }; };
  assert.deepEqual(await loadZhDict({ fetchFn: ok }), { cat: "猫" });
  assert.deepEqual(await loadZhDict({ fetchFn: ok }), { cat: "猫" });
  assert.equal(calls, 2);
});
