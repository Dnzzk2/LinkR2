import assert from "node:assert/strict";
import test from "node:test";

import { DESKTOP_HEADER, desktopFetch, setStandaloneToken } from "../desktopAccess";
import { cachedMediaUrl, clearMediaGrants, mediaUrl, previewBytes, PreviewTooLarge } from "../media";
import { prefersReducedMotion, subscribeMotion } from "../motion";

test("only local API requests carry the process token, with no redirect forwarding", async (t) => {
  const calls: RequestInit[] = [];
  t.mock.method(globalThis, "fetch", async (_: string, init: RequestInit) => {
    calls.push(init);
    return new Response();
  });
  setStandaloneToken("test-run");
  t.after(() => setStandaloneToken(""));
  for (const bad of ["https://example.invalid/api/data", "//other/api/secret", "/api/../media/file",
    "/api/%2e%2e/file", "/api/\\example.invalid", "/preview-media/test"]) {
    assert.throws(() => desktopFetch(bad), TypeError);
  }
  await desktopFetch("/api/usage?bucket=one", {
    credentials: "include", redirect: "follow", mode: "cors", headers: { "x-r2-connection": "A" },
  });
  assert.equal(calls.length, 1);
  const headers = new Headers(calls[0].headers);
  assert.equal(headers.get(DESKTOP_HEADER), "test-run");
  assert.equal(headers.get("x-r2-connection"), "A");
  assert.equal(calls[0].redirect, "error");
  assert.equal(calls[0].credentials, "same-origin");
  assert.equal(calls[0].mode, "same-origin");
});

const resource = "/preview-media/local/thumb?relativePath=";

test("thumbnail grants coalesce, split at the server limit and clear on lock", async (t) => {
  clearMediaGrants();
  const sizes: number[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "/api/media");
    const items: string[] = JSON.parse(String(init.body));
    sizes.push(items.length);
    return Response.json(items.map(x => x + "&grant=test"));
  });
  const requests = Array.from({ length: 135 }, (_, i) => mediaUrl(resource + i));
  assert.equal(mediaUrl(resource + 3), requests[3]);
  await Promise.all(requests);
  assert.deepEqual(sizes, [128, 7]);
  assert.equal(cachedMediaUrl(resource + 3), resource + "3&grant=test");
  clearMediaGrants();
  assert.equal(cachedMediaUrl(resource + 3), null);
  const request = mediaUrl(resource + "late");
  await Promise.resolve();
  clearMediaGrants();
  await assert.rejects(request, { name: "AbortError" });
  assert.equal(cachedMediaUrl(resource + "late"), null);
  await assert.rejects(mediaUrl("/api/vault/backup"));
});

test("preview limit is enforced on Content-Range, announced length and actual bytes", async (t) => {
  const signal = new AbortController().signal;
  const replies = [
    new Response("123", { headers: { "content-range": "bytes 0-2/7" }, status: 206 }),
    new Response("1234", { headers: { "content-length": "4" } }),
    new Response("1234"),
    new Response("123"),
  ];
  t.mock.method(globalThis, "fetch", async (_: string, init: RequestInit) => {
    assert.equal(new Headers(init.headers).get("range"), "bytes=0-3");
    return replies.shift()!;
  });
  for (let i = 0; i < 3; i++) await assert.rejects(previewBytes(resource, 3, signal), PreviewTooLarge);
  assert.equal(new TextDecoder().decode(await previewBytes(resource, 3, signal)), "123");
});

test("reduced motion is read at interaction time and subscriptions are removable", (t) => {
  const query = Object.assign(new EventTarget(), { matches: false });
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { matchMedia: () => query } });
  t.after(() => previous ? Object.defineProperty(globalThis, "window", previous) : Reflect.deleteProperty(globalThis, "window"));
  let changes = 0;
  const unsubscribe = subscribeMotion(() => { changes++; });
  assert.equal(prefersReducedMotion(), false);
  query.matches = true;
  query.dispatchEvent(new Event("change"));
  assert.equal(prefersReducedMotion(), true);
  unsubscribe();
  query.dispatchEvent(new Event("change"));
  assert.equal(changes, 1);
});
