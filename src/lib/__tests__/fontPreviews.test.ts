import assert from "node:assert/strict";
import test from "node:test";

import { prepareFontPreviews } from "../fontPreviews";

const fonts = [
  { family: "Menlo", label: "Menlo", mono: true },
  { family: "PingFang SC", label: "苹方", mono: false },
];

test("previews wait for decoding, share work on reopen and isolate mono samples", async (t) => {
  const drawn: string[] = [];
  const context = {
    font: "",
    scale() {},
    clearRect() {},
    fillText(sample: string) { drawn.push(sample); },
  };
  const canvas = {
    getContext: () => context,
    toDataURL: () => `data:image/png,${drawn.length}`,
  };
  let finish!: () => void;
  let notify!: () => void;
  const decoding = new Promise<void>((resolve) => { finish = resolve; });
  const started = new Promise<void>((resolve) => { notify = resolve; });
  const mocks = {
    document: { createElement: () => canvas, fonts: { load: async () => [] } },
    getComputedStyle: () => ({ getPropertyValue: () => "sans-serif" }),
    Image: class {
      src = "";
      decode() {
        notify();
        return this.src.endsWith(",2") ? Promise.reject(new Error("bad sample")) : decoding;
      }
    },
  };
  Object.assign(globalThis, mocks);
  t.after(() => {
    for (const key of Object.keys(mocks)) Reflect.deleteProperty(globalThis, key);
  });

  const pending = prepareFontPreviews(fonts, "ui");
  assert.equal(prepareFontPreviews(fonts, "ui"), pending);
  let finished = false;
  void pending.then(() => { finished = true; });
  await started;
  assert.equal(finished, false);
  finish();
  const ui = await pending;
  assert.deepEqual([...ui.keys()], ["local:Menlo"], "a failed image falls back to text");
  assert.equal(await prepareFontPreviews(fonts, "ui"), ui);
  const mono = await prepareFontPreviews(fonts, "mono");
  assert.deepEqual([...mono.keys()], ["local:Menlo"]);
  assert.deepEqual(drawn, ["Aa云", "Aa云", "Il01"]);
  assert.notEqual(await prepareFontPreviews([...fonts], "ui"), ui);
});

test("unavailable canvas leaves the live sample fallback available", async () => {
  assert.equal((await prepareFontPreviews([...fonts], "ui")).size, 0);
});
