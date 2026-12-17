import assert from "node:assert/strict";
import test from "node:test";

import { parseThemeSyncDetail } from "../themeSync";

test("theme sync accepts explicit light/dark and system-resolved events", () => {
  assert.deepEqual(parseThemeSyncDetail({ mode: "light", theme: "light" }), {
    mode: "light",
    theme: "light",
  });
  assert.deepEqual(parseThemeSyncDetail({ mode: "dark", theme: "dark" }), {
    mode: "dark",
    theme: "dark",
  });
  assert.deepEqual(parseThemeSyncDetail({ mode: "system", theme: "dark" }), {
    mode: "system",
    theme: "dark",
  });
  assert.deepEqual(parseThemeSyncDetail({ mode: "system", theme: "light" }), {
    mode: "system",
    theme: "light",
  });
});

test("theme sync rejects malformed or contradictory payloads", () => {
  assert.equal(parseThemeSyncDetail(null), null);
  assert.equal(parseThemeSyncDetail("dark"), null);
  assert.equal(parseThemeSyncDetail(undefined), null);
  assert.equal(parseThemeSyncDetail({}), null);
  assert.equal(parseThemeSyncDetail({ mode: "blue", theme: "light" }), null);
  assert.equal(parseThemeSyncDetail({ mode: "light", theme: "blue" }), null);
  assert.equal(parseThemeSyncDetail({ mode: "light", theme: "dark" }), null);
  assert.equal(parseThemeSyncDetail({ mode: "dark", theme: "light" }), null);
  assert.equal(parseThemeSyncDetail({ mode: "system", theme: "system" }), null);
});
