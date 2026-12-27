import test from "node:test";
import assert from "node:assert/strict";

import {
  buildDropSlots,
  checkTarget,
  downloadBestImage,
  downloadImage,
  fileNameFor,
  listFolders,
  MAX_DROP_SLOTS,
  MAX_IMAGE_BYTES,
  PairingExpiredError,
  pairingTargetLabel,
  parsePairingCode,
  uploadImage,
} from "../lib/api.js";
import { buildHdCandidates } from "../lib/hd-url.js";
import {
  buildOpticalFontVars,
  computeOpticalDropEm,
  fontDisplayName,
  hasCustomFont,
  needsOpticalAlignment,
  normalizeFonts,
  resolveFontFamily,
} from "../lib/fonts.js";
import { addRecent, normalizeRecent } from "../lib/recent.js";
import { captureHost, disabledHosts, siteEnabled } from "../lib/site-policy.js";

test("site policy stores only canonical exact HTTP hosts, including international sites", () => {
  const host = captureHost("https://EXAMPLE.test.:443/a?private=yes#url");
  assert.equal(host, "example.test");
  assert.equal(captureHost("https://例子.测试/"), "xn--fsqu00a.xn--0zwm56d");
  const blocked = disabledHosts([host, host, "example.test/path", false, null, "", "[::1]"]);
  assert.deepEqual([...blocked], [host, "[::1]"]);
  assert.equal(siteEnabled("http://example.test:1234/abc", blocked), false);
  assert.equal(siteEnabled("https://[::1]/hello", blocked), false);
  assert.equal(siteEnabled("https://sub.example.test", blocked), true);
  assert.equal(siteEnabled("https://anotherexample.test", blocked), true);
  for (const bad of [undefined, "file:///photo.png", "chrome://settings", "data:text/plain,link", "invalid"]) {
    assert.equal(captureHost(bad), "");
    assert.equal(siteEnabled(bad, blocked), false);
  }
});

const TOKEN = "a".repeat(64);
const PAIRING = {
  port: 8788,
  token: TOKEN,
  bucket: "photos",
  directory: "people/",
};

test("parsePairingCode accepts the desktop code and rejects malformed input", () => {
  assert.deepEqual(
    parsePairingCode(
      " 8788:ABCDEF0123456789".replace("ABCDEF0123456789", "a".repeat(64)) +
        "\n",
    ),
    {
      port: 8788,
      token: TOKEN,
    },
  );
  assert.throws(() => parsePairingCode("8788:short"), /格式不正确/);
  assert.throws(() => parsePairingCode("0:" + TOKEN), /端口无效/);
});

test("pairingTargetLabel is readable for folder and root targets", () => {
  assert.equal(pairingTargetLabel(PAIRING), "photos / people");
  assert.equal(
    pairingTargetLabel({ bucket: "photos", directory: "" }),
    "photos / 根目录",
  );
});

test("recent uploads keep the newest valid entries and ignore malformed rows", () => {
  const entry = (url) => ({
    url,
    formattedLink: `![image](${url})`,
  });
  const added = addRecent(
    [entry("https://cdn.example.com/old.png"), { nope: true }],
    entry("https://cdn.example.com/new.png"),
    2,
  );
  assert.deepEqual(
    added.map((item) => item.url),
    ["https://cdn.example.com/new.png", "https://cdn.example.com/old.png"],
  );
  assert.deepEqual(normalizeRecent([{ url: "missing-link" }, ...added], 1), [
    added[0],
  ]);
});

test("fileNameFor keeps a safe stem and uses the downloaded MIME type", () => {
  assert.equal(
    fileNameFor(
      {
        url: "https://cdn.example.com/a/person.jpg?size=large",
        alt: "人物 / 头像",
      },
      0,
      "image/webp",
    ),
    "人物-头像.webp",
  );
  assert.equal(
    fileNameFor(
      { url: "https://cdn.example.com/a/person.jpg", alt: "" },
      2,
      "image/png",
    ),
    "person.png",
  );
  assert.equal(
    fileNameFor(
      {
        url: "https://i.pinimg.com/736x/41/82/d7/4182d729b7232068ebaa4fa535e2ca91.jpg",
        alt: "其中包括图片：",
      },
      0,
      "image/jpeg",
    ),
    "pin-4182d729.jpg",
  );
  assert.equal(
    fileNameFor(
      {
        url: "https://i.pinimg.com/736x/41/82/d7/4182d729b7232068ebaa4fa535e2ca91.jpg",
        alt: "其中包括：一个戴帽子的像素小巫师拿着一叠书",
      },
      0,
      "image/jpeg",
    ),
    "pin-4182d729.jpg",
  );
  assert.equal(
    fileNameFor(
      {
        url: "https://i.pinimg.com/736x/c9/ba/be/c9babe6a545a4f1d766d4269be682644.jpg",
        alt: "This may contain: 1 person, outdoors",
      },
      0,
      "image/jpeg",
    ),
    "pin-c9babe6a.jpg",
  );
});

test("checkTarget posts the bearer token and returns the saved destination", async () => {
  let seen;
  const result = await checkTarget(PAIRING, {
    fetchImpl: async (url, init) => {
      seen = { url, init };
      return new Response(
        JSON.stringify({ bucket: "photos", directory: "people/" }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    },
  });
  assert.equal(seen.url, "http://127.0.0.1:8788/api/capture/status");
  assert.equal(seen.init.method, "POST");
  assert.equal(seen.init.headers.Authorization, `Bearer ${TOKEN}`);
  assert.deepEqual(result, { bucket: "photos", directory: "people/", fonts: null });
});

test("uploadImage posts the blob and parses the upload result", async () => {
  let seen;
  const blob = new Blob(["image-bytes"], { type: "image/png" });
  const result = await uploadImage(PAIRING, "人物 头像.png", blob, {
    fetchImpl: async (url, init) => {
      seen = { url, init };
      return new Response(
        JSON.stringify({
          key: "people/人物-头像.png",
          url: "https://cdn.example.com/people/人物-头像.png",
          isPresigned: true,
          formattedLink:
            "![人物-头像.png](https://cdn.example.com/people/人物-头像.png)",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  assert.match(seen.url, /\/api\/capture\/image\?name=/);
  assert.equal(seen.init.method, "POST");
  assert.equal(seen.init.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(seen.init.headers["Content-Type"], "image/png");
  assert.equal(seen.init.body, blob);
  assert.equal(result.key, "people/人物-头像.png");
  assert.equal(result.isPresigned, true);
  assert.match(result.formattedLink, /^!\[/);
});

test("an expired pairing is distinguishable from network failures", async () => {
  await assert.rejects(
    uploadImage(PAIRING, "a.png", new Blob(["x"], { type: "image/png" }), {
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: "配对码无效或已过期" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        }),
    }),
    (error) =>
      error instanceof PairingExpiredError && /过期/.test(error.message),
  );
  await assert.rejects(
    checkTarget(PAIRING, {
      fetchImpl: async () => {
        throw new TypeError("Failed to fetch");
      },
    }),
    /无法连接 LinkR2/,
  );
});

test("downloadImage rejects HTML pages, empty files, and oversized images", async () => {
  await assert.rejects(downloadImage("file:///tmp/a.png"), /不支持的图片地址/);
  await assert.rejects(
    downloadImage("https://cdn.example.com/a.jpg", {
      fetchImpl: async () =>
        new Response("<html></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    }),
    /返回了网页/,
  );
  await assert.rejects(
    downloadImage("https://cdn.example.com/a.jpg", {
      fetchImpl: async () =>
        new Response("", {
          status: 200,
          headers: { "content-type": "image/jpeg" },
        }),
    }),
    /为空/,
  );
  await assert.rejects(
    downloadImage("https://cdn.example.com/a.jpg", {
      fetchImpl: async () =>
        new Response(new Uint8Array(MAX_IMAGE_BYTES + 1), {
          status: 200,
          headers: { "content-type": "image/jpeg" },
        }),
    }),
    /20 MB/,
  );
});

test("downloadImage bypasses cache when retrying a failed image", async () => {
  const cacheModes = [];
  const blob = new Blob(["image"], { type: "image/png" });
  const fetchImpl = async (_url, init) => {
    cacheModes.push(init.cache);
    return new Response(blob, {
      status: 200,
      headers: { "content-type": "image/png" },
    });
  };
  await downloadImage("https://cdn.example.com/a.jpg", { fetchImpl });
  await downloadImage("https://cdn.example.com/a.jpg", {
    fetchImpl,
    bypassCache: true,
  });
  assert.deepEqual(cacheModes, ["force-cache", "reload"]);
});

test("buildDropSlots preserves bucket order, marks active directory, and disambiguates duplicates", () => {
  const slots = buildDropSlots(
    [
      {
        id: "c1",
        name: "Work",
        buckets: [
          { name: "mem", label: "mem" },
          { name: "my-files", label: "my-files" },
        ],
      },
      {
        id: "c2",
        name: "Personal",
        buckets: [{ name: "mem", label: "mem" }],
      },
    ],
    { connectionId: "c1", bucket: "my-files", directory: "refs/" },
    null,
  );
  assert.deepEqual(
    slots.map((s) => ({
      connectionId: s.connectionId,
      bucket: s.bucket,
      label: s.label,
      directory: s.directory,
      isDefault: s.isDefault,
    })),
    [
      { connectionId: "c1", bucket: "mem", label: "Work · mem", directory: "", isDefault: false },
      { connectionId: "c1", bucket: "my-files", label: "my-files", directory: "refs/", isDefault: true },
      { connectionId: "c2", bucket: "mem", label: "Personal · mem", directory: "", isDefault: false },
    ],
  );

  // Fallback when connections cache is empty
  const fallbackSlots = buildDropSlots([], null, {
    bucket: "photos",
    directory: "shots/",
  });
  assert.equal(fallbackSlots.length, 1);
  assert.equal(fallbackSlots[0].bucket, "photos");
  assert.equal(fallbackSlots[0].directory, "shots/");
  assert.equal(fallbackSlots[0].isDefault, true);

  // Truncation always keeps the default bucket
  const many = Array.from({ length: MAX_DROP_SLOTS + 3 }, (_, idx) => ({
    name: `b-${idx}`,
    label: `b-${idx}`,
  }));
  const trimmed = buildDropSlots(
    [{ id: "c1", name: "R2", buckets: many }],
    { connectionId: "c1", bucket: `b-${MAX_DROP_SLOTS + 2}`, directory: "" },
    null,
  );
  assert.equal(trimmed.length, MAX_DROP_SLOTS);
  assert.ok(trimmed.some((s) => s.bucket === `b-${MAX_DROP_SLOTS + 2}` && s.isDefault));
});

test("buildHdCandidates upgrades common CDN URLs and preserves original fallback", () => {
  const pin = buildHdCandidates(
    "https://i.pinimg.com/474x/41/82/d7/4182d729b7232068ebaa4fa535e2ca91.jpg",
  );
  assert.equal(
    pin[0],
    "https://i.pinimg.com/originals/41/82/d7/4182d729b7232068ebaa4fa535e2ca91.jpg",
  );
  assert.ok(
    pin.includes(
      "https://i.pinimg.com/originals/41/82/d7/4182d729b7232068ebaa4fa535e2ca91.png",
    ),
  );
  assert.equal(
    pin.at(-1),
    "https://i.pinimg.com/474x/41/82/d7/4182d729b7232068ebaa4fa535e2ca91.jpg",
  );

  const tw = buildHdCandidates(
    "https://pbs.twimg.com/media/AbCdEfG?format=jpg&name=small",
  );
  assert.equal(
    tw[0],
    "https://pbs.twimg.com/media/AbCdEfG?format=jpg&name=orig",
  );

  const unsplash = buildHdCandidates(
    "https://images.unsplash.com/photo-123?auto=format&fit=crop&w=400&q=60",
  );
  assert.equal(unsplash[0], "https://images.unsplash.com/photo-123");

  const weibo = buildHdCandidates(
    "https://wx2.sinaimg.cn/mw690/006abc123.jpg",
  );
  assert.equal(weibo[0], "https://wx2.sinaimg.cn/large/006abc123.jpg");

  const wiki = buildHdCandidates(
    "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Cat.jpg/640px-Cat.jpg",
  );
  assert.equal(
    wiki[0],
    "https://upload.wikimedia.org/wikipedia/commons/a/ab/Cat.jpg",
  );

  const wp = buildHdCandidates("https://blog.example.com/uploads/hero-300x200.jpg");
  assert.equal(wp[0], "https://blog.example.com/uploads/hero.jpg");

  const bili = buildHdCandidates(
    "https://i0.hdslb.com/bfs/archive/abc123.jpg@672w_378h_1c.webp",
  );
  assert.equal(bili[0], "https://i0.hdslb.com/bfs/archive/abc123.jpg");

  const nextImg = buildHdCandidates(
    "https://site.example.com/_next/image?url=https%3A%2F%2Fcdn.example.com%2Fpic-400x300.jpg&w=640&q=75",
  );
  assert.equal(nextImg[0], "https://cdn.example.com/pic.jpg");

  // Mainstream Chinese & global sites
  const huaban = buildHdCandidates(
    "https://gd-hbimg.huaban.com/abcdef123456_fw658webp",
  );
  assert.equal(huaban[0], "https://gd-hbimg.huaban.com/abcdef123456");

  const zcool = buildHdCandidates(
    "https://img.zcool.cn/community/01abc123.jpg@1280w_1l_2o_100sh.jpg",
  );
  assert.equal(zcool[0], "https://img.zcool.cn/community/01abc123.jpg");

  const zhihu = buildHdCandidates(
    "https://pic1.zhimg.com/v2-abcdef123456_720w.jpg",
  );
  assert.equal(zhihu[0], "https://pic1.zhimg.com/v2-abcdef123456_r.jpg");
  assert.equal(zhihu[1], "https://pic1.zhimg.com/v2-abcdef123456.jpg");

  const douban = buildHdCandidates(
    "https://img2.doubanio.com/view/photo/m/public/p28912345.jpg",
  );
  assert.equal(
    douban[0],
    "https://img2.doubanio.com/view/photo/raw/public/p28912345.jpg",
  );
  assert.equal(
    douban[1],
    "https://img2.doubanio.com/view/photo/l/public/p28912345.jpg",
  );

  const lofter = buildHdCandidates(
    "https://imglf4.lf127.net/img/abc123.jpg?imageView&thumbnail=500x0&quality=96",
  );
  assert.equal(lofter[0], "https://imglf4.lf127.net/img/abc123.jpg");

  const pexels = buildHdCandidates(
    "https://images.pexels.com/photos/1234/pexels-photo-1234.jpeg?auto=compress&cs=tinysrgb&w=600",
  );
  assert.equal(
    pexels[0],
    "https://images.pexels.com/photos/1234/pexels-photo-1234.jpeg",
  );

  const medium = buildHdCandidates(
    "https://miro.medium.com/v2/resize:fit:700/format:webp/1*abcdef.png",
  );
  assert.equal(medium[0], "https://miro.medium.com/v2/1*abcdef.png");

  const discord = buildHdCandidates(
    "https://media.discordapp.net/attachments/111/222/shot.png?ex=abc&width=400&height=300&format=webp",
  );
  assert.equal(
    discord[0],
    "https://cdn.discordapp.com/attachments/111/222/shot.png?ex=abc",
  );
});

test("downloadBestImage upgrades to HD when available and falls back cleanly on 404", async () => {
  const hdBytes = new Blob(["hd-image-bytes"], { type: "image/png" });
  const sdBytes = new Blob(["sd-bytes"], { type: "image/jpeg" });

  // Case 1: Pinterest /originals/ succeeds
  const okRes = await downloadBestImage(
    "https://i.pinimg.com/474x/aa/bb/cc/deadbeef12345678.jpg",
    {
      fetchImpl: async (url) => {
        if (url.includes("/originals/") && url.endsWith(".png")) {
          return new Response(hdBytes, {
            status: 200,
            headers: { "content-type": "image/png" },
          });
        }
        return new Response("missing", { status: 404 });
      },
    },
  );
  assert.equal(okRes.upgradedHd, true);
  assert.match(okRes.resolvedUrl, /\/originals\/.*\.png$/);
  assert.equal(okRes.blob.type, "image/png");

  // Case 2: All HD upgrades 404 -> falls back cleanly to original URL
  const fallbackRes = await downloadBestImage(
    "https://i.pinimg.com/474x/aa/bb/cc/deadbeef12345678.jpg",
    {
      fetchImpl: async (url) => {
        if (url.includes("/474x/")) {
          return new Response(sdBytes, {
            status: 200,
            headers: { "content-type": "image/jpeg" },
          });
        }
        return new Response("missing", { status: 404 });
      },
    },
  );
  assert.equal(fallbackRes.upgradedHd, false);
  assert.match(fallbackRes.resolvedUrl, /\/474x\//);
});

test("font helper normalizes presets and local families safely", () => {
  assert.deepEqual(normalizeFonts(null), { ui: "sf-pro", mono: "system" });
  assert.deepEqual(normalizeFonts({ ui: "sf-pro", mono: "sf-pro" }), {
    ui: "sf-pro",
    mono: "system",
  });
  assert.deepEqual(normalizeFonts({ ui: "plex", mono: "plex" }), {
    ui: "plex",
    mono: "plex",
  });
  assert.deepEqual(normalizeFonts({ ui: "plex", mono: "system" }), {
    ui: "plex",
    mono: "system",
  });
  assert.deepEqual(normalizeFonts({ ui: "local:LXGW WenKai", mono: "local:Maple Mono" }), {
    ui: "local:LXGW WenKai",
    mono: "local:Maple Mono",
  });
  // Removed presets and unknown or control-character strings reset to defaults
  assert.deepEqual(normalizeFonts({ ui: "local:bad\nfont", mono: "unknown" }), {
    ui: "sf-pro",
    mono: "system",
  });
  assert.deepEqual(normalizeFonts({ ui: "geist", mono: "jetbrains" }), {
    ui: "sf-pro",
    mono: "system",
  });
  const sfPro = resolveFontFamily("ui", "sf-pro");
  assert.match(sfPro, /^-apple-system, BlinkMacSystemFont, "SF Pro",/);
  assert.match(sfPro, /"PingFang SC"/);
  assert.equal(resolveFontFamily("ui", "missing"), sfPro);
  const systemMono = resolveFontFamily("mono", "system");
  assert.match(systemMono, /^ui-monospace, "SF Mono", Menlo,/);
  assert.equal(resolveFontFamily("mono", "missing"), systemMono);
  assert.match(resolveFontFamily("ui", "plex"), /^"LinkR2 IBM Plex Sans", "LinkR2 UI SC",/);
  assert.match(resolveFontFamily("mono", "plex"), /^"LinkR2 IBM Plex Mono",/);
  assert.doesNotMatch(
    resolveFontFamily("ui", "plex"),
    /Geom|Geist|Inter|JetBrains/,
  );
  assert.equal(resolveFontFamily("ui", "local:LXGW WenKai"), `"LXGW WenKai", ${sfPro}`);
  assert.equal(resolveFontFamily("mono", "local:Maple Mono"), `"Maple Mono", ${systemMono}`);
  assert.equal(fontDisplayName("ui", "local:霞鹜文楷"), "霞鹜文楷");
  assert.equal(fontDisplayName("ui", "plex"), "IBM Plex Sans");
  assert.equal(fontDisplayName("ui", "sf-pro"), "SF Pro");
  assert.equal(fontDisplayName("ui", "geist"), "SF Pro");
  assert.equal(fontDisplayName("mono", "plex"), "IBM Plex Mono");
  assert.equal(fontDisplayName("mono", "jetbrains"), "系统默认");
  assert.equal(hasCustomFont({ ui: "sf-pro", mono: "system" }), false);
  assert.equal(hasCustomFont({ ui: "sf-pro", mono: "plex" }), true);
  assert.equal(hasCustomFont({ ui: "plex", mono: "plex" }), true);
  assert.equal(hasCustomFont({ ui: "plex", mono: "system" }), true);
  assert.equal(hasCustomFont({ ui: "serif", mono: "plex" }), true);

  assert.equal(computeOpticalDropEm(96.8, 21.2, 70.5, 0, 100), 0);
  const zhuque = computeOpticalDropEm(115, 25, 63.7, 0, 100);
  assert.ok(zhuque > 0.13 && zhuque < 0.135);
  assert.equal(buildOpticalFontVars(0).adjusted, false);
  assert.equal(buildOpticalFontVars(zhuque).adjusted, true);
  assert.equal(buildOpticalFontVars(zhuque).iconY, `${zhuque}em`);
  assert.equal(needsOpticalAlignment("system"), false);
  assert.equal(needsOpticalAlignment("sf-pro"), false);
  assert.equal(needsOpticalAlignment("plex"), false);
  assert.equal(needsOpticalAlignment("local:Zhuque Fangsong"), true);
});

test("dual local + R2 targets format labels, buildDropSlots, listFolders, and uploadImage cleanly", async () => {
  assert.equal(
    pairingTargetLabel({
      targetKind: "local",
      spaceId: "sp-1",
      spaceName: "UI灵感",
      directory: "",
    }),
    "本地 · UI灵感 / 根目录",
  );
  assert.equal(
    pairingTargetLabel({
      targetKind: "local",
      spaceId: "sp-1",
      spaceName: "UI灵感",
      directory: "cards/",
    }),
    "本地 · UI灵感 / cards",
  );

  const slots = buildDropSlots(
    [
      {
        id: "c1",
        name: "R2",
        buckets: [
          { name: "mem", label: "mem" },
          { name: "assets", label: "assets" },
        ],
      },
    ],
    {
      targetKind: "local",
      spaceId: "sp-1",
      spaceName: "UI灵感",
      directory: "hero/",
    },
    null,
    [
      { id: "sp-1", name: "UI灵感", exists: true },
      { id: "sp-2", name: "角色设定", exists: true },
      { id: "sp-missing", name: "已移动", exists: false },
    ],
  );
  assert.deepEqual(
    slots.map((s) => ({
      targetKind: s.targetKind,
      spaceId: s.spaceId,
      bucket: s.bucket,
      label: s.label,
      directory: s.directory,
      isDefault: s.isDefault,
    })),
    [
      { targetKind: "local", spaceId: "sp-1", bucket: "", label: "UI灵感", directory: "hero/", isDefault: true },
      { targetKind: "local", spaceId: "sp-2", bucket: "", label: "角色设定", directory: "", isDefault: false },
      { targetKind: "r2", spaceId: "", bucket: "mem", label: "mem", directory: "", isDefault: false },
      { targetKind: "r2", spaceId: "", bucket: "assets", label: "assets", directory: "", isDefault: false },
    ],
  );

  let folderSeen;
  const localFolders = await listFolders(
    PAIRING,
    { targetKind: "local", spaceId: "sp-1", prefix: "" },
    {
      fetchImpl: async (url, init) => {
        folderSeen = { url, body: JSON.parse(init.body) };
        return new Response(JSON.stringify({ folders: ["cards/", "hero/"] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    },
  );
  assert.deepEqual(folderSeen.body, {
    targetKind: "local",
    spaceId: "sp-1",
    prefix: "",
  });
  assert.deepEqual(localFolders, ["cards/", "hero/"]);

  let uploadSeen;
  const saved = await uploadImage(
    PAIRING,
    "card.png",
    new Blob(["png"], { type: "image/png" }),
    {
      target: {
        targetKind: "local",
        spaceId: "sp-1",
        spaceName: "UI灵感",
        directory: "cards/",
      },
      pageUrl: "https://example.com/pin/1",
      pageTitle: "Card Pin",
      fetchImpl: async (url, init) => {
        uploadSeen = { url, init };
        return new Response(
          JSON.stringify({
            savedLocal: true,
            spaceId: "sp-1",
            spaceName: "UI灵感",
            key: "cards/card.png",
            url: "",
            formattedLink: "",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    },
  );
  const parsedUrl = new URL(uploadSeen.url);
  assert.equal(parsedUrl.searchParams.get("targetKind"), "local");
  assert.equal(parsedUrl.searchParams.get("spaceId"), "sp-1");
  assert.equal(parsedUrl.searchParams.get("directory"), "cards/");
  assert.equal(parsedUrl.searchParams.get("pageUrl"), "https://example.com/pin/1");
  assert.equal(parsedUrl.searchParams.get("pageTitle"), "Card Pin");
  assert.equal(saved.savedLocal, true);
  assert.equal(saved.spaceName, "UI灵感");
  assert.equal(saved.key, "cards/card.png");
  assert.equal(saved.formattedLink, "");
});
