import assert from "node:assert/strict";
import test from "node:test";

import {
  builtinFontOptions, filterFontOptions, pickerFontId, prepareSystemFontOptions,
} from "../fontPickerModel";
import { DEFAULT_FONTS, parseFonts } from "../fonts";

const en = (name: string) => name === "系统默认" ? "System default" : name;
const installed = [
  { family: "SF Pro", label: "SF Pro", mono: false },
  { family: "SF Pro Display", label: "SF Pro Display", mono: false },
  { family: "SF Mono", label: "SF Mono", mono: true },
];

test("the macOS UI picker offers one default under both names and preserves installed variants", () => {
  for (const translate of [en, (name: string) => name]) {
    const presets = builtinFontOptions("ui", translate, true);
    assert.equal(presets[0].name, translate("系统默认"));
    assert.equal(presets[0].alias, "SF Pro");
    for (const query of ["系统默认", "System default", "sf pro", "SFPro"]) {
      assert.deepEqual(filterFontOptions(presets, query).map(o => o.id), [DEFAULT_FONTS.ui]);
    }
  }
  const system = prepareSystemFontOptions(installed, "ui", "en", true);
  assert.ok(!system.indexById.has("local:SF Pro"));
  assert.ok(system.indexById.has("local:SF Pro Display"));
  assert.ok(prepareSystemFontOptions(installed, "ui", "en", false).indexById.has("local:SF Pro"));
});

test("existing macOS settings select the same row while mono and non-Mac presets stay independent", () => {
  for (const ui of ["system", "sf-pro", "local:SF Pro"]) {
    const saved = parseFonts(JSON.stringify({ ui, mono: "local:SF Mono" }));
    assert.equal(pickerFontId("ui", saved.ui, true), DEFAULT_FONTS.ui);
    assert.equal(pickerFontId("mono", saved.mono, true), "local:SF Mono");
    assert.equal(pickerFontId("ui", saved.ui, false), ui);
  }
  assert.equal(pickerFontId("mono", "system", true), "system");
  assert.deepEqual(builtinFontOptions("mono", en, true).map(o => o.id), ["system", "plex"]);
  assert.equal(builtinFontOptions("ui", en, false).find(o => o.id === "system")?.name, "System default");
});
