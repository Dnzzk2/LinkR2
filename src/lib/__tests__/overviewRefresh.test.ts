import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { OverviewPage } from "../../components/OverviewPage";
import { observeAnimatedHeight } from "../../hooks/useAnimatedHeight";
import type { ActivityEvent, Overview } from "../../types";
import { api } from "../api";
import { I18nProvider } from "../i18n";
import {
  clearOverviewCache, getCachedOverview, loadOverview, setCachedEvents, setCachedOverview,
} from "../overviewCache";

test("the first refresh ignores entrance overflow and follows the mounted card's layout", () => {
  const animations: Keyframe[][] = [];
  let resize: (() => void) | undefined;
  let frameHeight: number | undefined;
  const card = {
    style: { overflow: "" },
    height: 180,
    clientHeight: 178,
    scrollHeight: 182,
    get offsetHeight() { return frameHeight ?? this.height; },
    getBoundingClientRect() { return { height: this.offsetHeight }; },
    animate(frames: Keyframe[]) {
      animations.push(frames);
      return { finished: new Promise(() => {}), cancel() { frameHeight = undefined; } };
    },
  };
  const original = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
  Object.defineProperty(globalThis, "ResizeObserver", {
    configurable: true,
    value: class {
      constructor(callback: () => void) { resize = callback; }
      observe(el: HTMLElement) { assert.equal(el, card); }
      disconnect() { resize = undefined; }
    },
  });
  try {
    const tracker = observeAnimatedHeight(card as unknown as HTMLElement);
    tracker.update(280);
    // The translated bucket rows settle without changing the section's border box.
    card.scrollHeight = card.clientHeight;
    tracker.update(280);
    tracker.update(280);
    assert.equal(animations.length, 0);
    // A font or viewport change can resize a mounted card between React commits.
    card.height = 190;
    resize!();
    tracker.update(280);
    assert.equal(animations.length, 0);
    card.height = 230;
    tracker.update(280);
    assert.deepEqual(animations[0], [{ height: "190px" }, { height: "230px" }]);
    frameHeight = 210;
    card.height = 150;
    tracker.update(280);
    assert.deepEqual(animations[1], [{ height: "210px" }, { height: "150px" }]);
    tracker.disconnect();
    assert.equal(resize, undefined);
    assert.equal(card.style.overflow, "");
  } finally {
    if (original) Object.defineProperty(globalThis, "ResizeObserver", original);
    else Reflect.deleteProperty(globalThis, "ResizeObserver");
  }
});

const snapshot: Overview = {
  range: "30d", asOf: "2026-12-25T12:00:00Z", connections: [], actions: [],
  totals: { connections: 1, accountsTotal: 1, accountsWithAnalytics: 1, buckets: 2,
    storageBytes: 300, objects: 2 },
  buckets: ["a", "b"].map(name => ({
    name, connectionId: "one", connectionName: "Studio", storageBytes: 150, objectCount: 1,
  })),
  activity: [],
};

function render(data: Overview) {
  setCachedOverview(data);
  try {
    return renderToStaticMarkup(h(I18nProvider, { children: h(OverviewPage, {
      connections: [], health: {}, onOpenBucket() {}, onOpenConnection() {}, onAddConnection() {},
    }) }));
  } finally {
    setCachedOverview(null);
  }
}

test("activity and storage share a stretched row only for multiple non-empty buckets", () => {
  const [a, b] = snapshot.buckets;
  const single = render({ ...snapshot, buckets: [a, { ...b, storageBytes: 0 }] });
  assert.doesNotMatch(single, /pathLength="100"/i);
  const pair = render({ ...snapshot, buckets: [
    { ...a, name: "my-files", storageBytes: 13 * 1024 ** 2 },
    { ...b, name: "mem", storageBytes: 142 * 1024 ** 2 },
  ] });
  assert.match(pair, /items-stretch gap-5 lg:grid-cols-2/);
  assert.equal(pair.match(/pathLength="100"/gi)?.length, 2);
  assert.match(pair, /mem<[^]*91\.6%[^]*my-files<[^]*8\.4%/);
});

test("the storage ring includes buckets beyond the six largest in its total and legend", () => {
  const many = render({ ...snapshot, buckets: Array.from({ length: 8 }, (_, i) => ({
    ...snapshot.buckets[0], name: `b${i}`, storageBytes: 100,
  })) });
  assert.equal(many.match(/pathLength="100"/gi)?.length, 7);
  assert.match(many, /800<[^]*200 B<[^]*25\.0%/);
});

test("overview keeps the activity and trend chart space when samples arrive", () => {
  const empty = render(snapshot);
  const samples = ["2026-12-24", "2026-12-25"].map(date => ({
    date, classA: 10, classB: 20, bytes: 300, objects: 2,
  }));
  const populated = render({ ...snapshot, activity: samples, objects: samples, storage: samples });
  for (const html of [empty, populated]) {
    assert.match(html, /chart-hatch flex h-40/);
    assert.doesNotMatch(html, /data-refresh-in/);
  }
  assert.equal(empty.match(/min-h-\[7\.625rem\]/g)?.length, 2);
  assert.equal(populated.match(/data-chart-index=/g)?.length, 32);
});

const partial: Overview = {
  ...snapshot, partial: true,
  totals: { ...snapshot.totals, storageBytes: 0 },
  buckets: snapshot.buckets.map(bucket => ({ ...bucket, storageBytes: null })),
};

function startRefresh(t: TestContext, hasOverview: boolean, retry: () => Promise<Overview>) {
  t.after(clearOverviewCache);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  if (hasOverview) setCachedOverview(snapshot);
  const requests: boolean[] = [];
  t.mock.method(api, "overview", async (refresh: boolean) => {
    requests.push(refresh);
    return requests.length === 1 ? partial : retry();
  });
  t.mock.method(api.activity, "list", async () => ({ events: [] }));
  const controller = new AbortController();
  const updates: Overview[] = [];
  const done = loadOverview({
    refresh: hasOverview, hasOverview, signal: controller.signal,
    onSnapshot: data => updates.push(data),
  });
  return { requests, updates, done, controller };
}

const flush = () => new Promise<void>(resolve => setImmediate(resolve));

test("refresh keeps a two-column snapshot until the storage retry settles", async t => {
  const { updates, requests, done } = startRefresh(t, true, async () => snapshot);
  await flush();
  t.mock.timers.tick(1499);
  assert.deepEqual(requests, [true]);
  assert.deepEqual(updates, []);
  assert.equal(getCachedOverview(), snapshot);
  t.mock.timers.tick(1);
  await done;
  assert.deepEqual(requests, [true, true]);
  assert.deepEqual(updates, [snapshot]);
});

test("cold start shows available data immediately and retries only once", async t => {
  const { updates, requests, done } = startRefresh(t, false, async () => snapshot);
  await flush();
  assert.deepEqual(updates, [partial]);
  t.mock.timers.tick(1500);
  await done;
  assert.deepEqual(requests, [false, true]);
  assert.deepEqual(updates, [partial, snapshot]);
});

test("a failed retry still publishes the first response", async t => {
  const { updates, done } = startRefresh(t, true, async () => { throw Error("offline"); });
  await flush();
  t.mock.timers.tick(1500);
  await done;
  assert.deepEqual(updates, [partial]);
  assert.equal(getCachedOverview(), partial);
});

test("superseding a refresh cancels its scheduled retry", async t => {
  const { controller, requests, done } = startRefresh(t, true, async () => snapshot);
  await flush();
  controller.abort();
  await assert.rejects(done, { name: "AbortError" });
  t.mock.timers.tick(1500);
  assert.deepEqual(requests, [true]);
});

test("an in-flight retry cannot repopulate a cleared workspace", async t => {
  const { controller, updates, done } = startRefresh(t, true, async () => {
    controller.abort();
    clearOverviewCache();
    return snapshot;
  });
  await flush();
  t.mock.timers.tick(1500);
  await done;
  assert.deepEqual(updates, []);
  assert.equal(getCachedOverview(), null);
});

test("a temporary activity failure preserves recent events while an empty result clears them", async t => {
  t.after(clearOverviewCache);
  const events: ActivityEvent[] = [{
    id: "record", at: snapshot.asOf, type: "upload", status: "success", connectionId: "one", bucket: "a",
  }];
  setCachedEvents(events);
  t.mock.method(api, "overview", async () => snapshot);
  const list = t.mock.method(api.activity, "list", async () => ({ events: [] }));
  list.mock.mockImplementationOnce(async () => { throw Error("offline"); });
  const updates: ActivityEvent[][] = [];
  const refresh = () => loadOverview({
    refresh: true, hasOverview: true, signal: new AbortController().signal,
    onSnapshot: (_, recent) => updates.push(recent),
  });
  await refresh();
  await refresh();
  assert.deepEqual(updates, [events, []]);
});
