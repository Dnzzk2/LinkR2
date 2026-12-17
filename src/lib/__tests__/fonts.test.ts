import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_FONTS, MONO_FONTS, UI_FONTS, fontFamily, parseFonts } from "../fonts";

test("every font combination survives a preference round trip", () => {
  for (const ui of Object.keys(UI_FONTS)) {
    for (const mono of Object.keys(MONO_FONTS)) {
      assert.deepEqual(parseFonts(JSON.stringify({ ui, mono })), { ui, mono });
    }
  }
});

test("missing or corrupted preferences keep the system fonts", () => {
  for (const raw of [null, "", "null", "{", "[]", '{"ui":"constructor","mono":["geist"]}']) {
    assert.deepEqual(parseFonts(raw), DEFAULT_FONTS);
  }
});

test("a missing or unsupported font only resets its own role", () => {
  assert.deepEqual(parseFonts('{"ui":"inter"}'), { ui: "inter", mono: "system" });
  assert.deepEqual(parseFonts('{"ui":"jetbrains","mono":"geist"}'), { ui: "system", mono: "geist" });
});

test("local preferences use the family name across restarts and keep a system fallback", () => {
  const pair = { ui: "local:PingFang SC", mono: "local:Menlo" };
  assert.deepEqual(parseFonts(JSON.stringify(pair)), pair);
  assert.equal(fontFamily("ui", pair.ui), '"PingFang SC", var(--system-ui-font)');
  assert.equal(fontFamily("mono", pair.mono), '"Menlo", var(--system-mono-font)');
  assert.notEqual(fontFamily("ui", "local:Inter"), fontFamily("ui", "inter"));
  assert.notEqual(fontFamily("mono", "local:Geist Mono"), fontFamily("mono", "geist"));
});

test("invalid local names fall back and punctuation stays inside a single family", () => {
  assert.deepEqual(parseFonts(JSON.stringify({ ui: "local:  ", mono: "local:a\nb" })), DEFAULT_FONTS);
  const name = 'Demo "Serif", Bold';
  assert.equal(fontFamily("ui", "local:" + name), JSON.stringify(name) + ", var(--system-ui-font)");
});
