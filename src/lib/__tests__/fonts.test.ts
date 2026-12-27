import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_FONTS, MONO_FONTS, UI_FONTS, fontFamily, parseFonts } from "../fonts";

test("SF Pro and system monospace are the defaults, with Plex available on request", () => {
  assert.deepEqual(parseFonts(null), { ui: "sf-pro", mono: "system" });
  assert.equal(UI_FONTS[DEFAULT_FONTS.ui].name, "SF Pro");
  assert.match(fontFamily("ui", DEFAULT_FONTS.ui), /^-apple-system, BlinkMacSystemFont, "SF Pro",/);
  assert.match(fontFamily("ui", DEFAULT_FONTS.ui), /"PingFang SC"/);
  assert.match(fontFamily("ui", "plex"), /^"LinkR2 IBM Plex Sans"/);
  assert.equal(fontFamily("mono", DEFAULT_FONTS.mono), "var(--system-mono-font)");
  assert.match(fontFamily("mono", "plex"), /^"LinkR2 IBM Plex Mono",/);
  assert.deepEqual(parseFonts('{"ui":"plex","mono":"sf-pro"}'), { ui: "plex", mono: "system" });
});

test("every font combination survives a preference round trip", () => {
  for (const ui of Object.keys(UI_FONTS)) {
    for (const mono of Object.keys(MONO_FONTS)) {
      assert.deepEqual(parseFonts(JSON.stringify({ ui, mono })), { ui, mono });
    }
  }
});

test("missing or corrupted preferences keep the default fonts", () => {
  for (const raw of [null, "", "null", "{", "[]", '{"ui":"constructor","mono":["geist"]}']) {
    assert.deepEqual(parseFonts(raw), DEFAULT_FONTS);
  }
});

test("a missing or unsupported font only resets its own role", () => {
  assert.deepEqual(parseFonts('{"ui":"serif","mono":"geist"}'), {
    ui: "serif",
    mono: "system",
  });
  assert.deepEqual(parseFonts('{"ui":"inter","mono":"jetbrains"}'), DEFAULT_FONTS);
  assert.deepEqual(parseFonts('{"mono":"local:Menlo"}'), {
    ui: "sf-pro",
    mono: "local:Menlo",
  });
});

test("local preferences use the family name across restarts and keep a system fallback", () => {
  const pair = { ui: "local:PingFang SC", mono: "local:Menlo" };
  assert.deepEqual(parseFonts(JSON.stringify(pair)), pair);
  assert.equal(
    fontFamily("ui", pair.ui),
    `"PingFang SC", ${UI_FONTS["sf-pro"].family}`,
  );
  assert.equal(
    fontFamily("mono", pair.mono),
    '"Menlo", var(--system-mono-font)',
  );
  assert.notEqual(
    fontFamily("ui", "local:IBM Plex Sans"),
    fontFamily("ui", "plex"),
  );
  assert.notEqual(
    fontFamily("mono", "local:IBM Plex Mono"),
    fontFamily("mono", "plex"),
  );
  assert.notEqual(fontFamily("mono", "local:Menlo"), fontFamily("mono", "system"));
  assert.equal(fontFamily("ui", "missing"), UI_FONTS["sf-pro"].family);
  assert.equal(fontFamily("mono", "missing"), MONO_FONTS.system.family);
});

test("invalid local names fall back and punctuation stays inside a single family", () => {
  assert.deepEqual(parseFonts(JSON.stringify({ ui: "local:  ", mono: "local:a\nb" })), DEFAULT_FONTS);
  const name = 'Demo "Serif", Bold';
  assert.equal(
    fontFamily("ui", "local:" + name),
    `${JSON.stringify(name)}, ${UI_FONTS["sf-pro"].family}`,
  );
});
