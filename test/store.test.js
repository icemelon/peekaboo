import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanLength, cleanSettings, MAX_ROUND } from "../js/store.js";

test("round length: 1–200 or endless; anything else falls back", () => {
  assert.equal(cleanLength(35, 20), 35);
  assert.equal(cleanLength("35", 20), 35);
  assert.equal(cleanLength(0, 20, { allowEndless: true }), 0);
  assert.equal(cleanLength(0, 20), 20, "0 is only valid where endless is allowed");
  for (const bad of [-5, 3.5, MAX_ROUND + 1, "abc", null, undefined]) assert.equal(cleanLength(bad, 20), 20, String(bad));
});

test("settings: default 20; any valid length is kept; old picker leftovers are dropped", () => {
  assert.equal(cleanSettings({}).smartLength, 20);
  assert.equal(cleanSettings({ smartLength: 35 }).smartLength, 35);
  assert.equal(cleanSettings({ smartLength: 0 }).smartLength, 0, "old Endless setting is still readable");
  assert.equal("smartCustom" in cleanSettings({ smartLength: 35, smartCustom: 35 }), false);
  assert.equal(cleanSettings({ smartLength: "nonsense" }).smartLength, 20);
  assert.equal(cleanSettings({ sessionSize: 30 }).smartLength, 20, "pre-accounts setting migrates");
});
