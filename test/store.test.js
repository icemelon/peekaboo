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

test("settings: default 20; custom lengths are remembered; old 10-card rounds become custom", () => {
  assert.equal(cleanSettings({}).smartLength, 20);
  assert.equal(cleanSettings({}).smartCustom, null);
  const custom = cleanSettings({ smartLength: 35 });
  assert.deepEqual([custom.smartLength, custom.smartCustom], [35, 35]);
  const backTo20 = cleanSettings({ smartLength: 20, smartCustom: 35 });
  assert.deepEqual([backTo20.smartLength, backTo20.smartCustom], [20, 35], "switching to 20 keeps the custom number");
  const endless = cleanSettings({ smartLength: 0, smartCustom: 50 });
  assert.deepEqual([endless.smartLength, endless.smartCustom], [0, 50]);
  const old = cleanSettings({ smartLength: 10 });
  assert.deepEqual([old.smartLength, old.smartCustom], [10, 10]);
  assert.equal(cleanSettings({ smartLength: "nonsense" }).smartLength, 20);
  assert.equal(cleanSettings({ sessionSize: 30 }).smartLength, 20, "pre-accounts setting migrates");
});
