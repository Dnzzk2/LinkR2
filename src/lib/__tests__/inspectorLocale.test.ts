import assert from "node:assert/strict";
import test from "node:test";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  InspectorDrawer,
  type InspectorTarget,
} from "../../components/InspectorDrawer";
import { TooltipProvider } from "../../components/ui/tooltip";
import { I18nProvider } from "../i18n";

function noop() {}

function fixture(kind: "local" | "r2", count: number): InspectorTarget {
  const entries = Array.from({ length: count }, (_, i) => ({
    name: `photo-${i}.png`, size: 1024, lastModified: "", key: `photo-${i}.png`,
  }));
  if (kind === "local") {
    return {
      kind, spaceId: "s", spaceName: "Photos", subpath: "",
      files: entries.map(file => ({
        ...file, relativePath: file.name, uploads: [], contentType: "image/png",
      })),
      statusByPath: new Map(), cloudChecksByPath: new Map(),
      onPreview: noop, onRevealFolder: noop, onCopyCloudLink: noop, onPromote: noop,
      onMove: noop, onDuplicate: noop, onRename: noop, onReveal: noop, onDelete: noop,
      onOpenRemoteLocation: noop, onReceiptMutated: noop,
    };
  }
  return {
    kind, connectionId: "r", bucket: "test", files: entries,
    onPreview: noop, onDownload: noop, onDownloadMany: noop, onShare: noop,
    onCopy: noop, onMove: noop, onDelete: noop,
  };
}

function render(target: InspectorTarget) {
  return renderToStaticMarkup(h(I18nProvider, {
    children: h(TooltipProvider, null, h(InspectorDrawer, { open: true, onClose: noop, target })),
  }));
}

for (const locale of ["en", "zh"]) {
  test(`inspector header and selection states share the workspace style and locale (${locale})`, context => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    context.after(() => {
      if (previous) Object.defineProperty(globalThis, "localStorage", previous);
      else Reflect.deleteProperty(globalThis, "localStorage");
    });
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true, value: { getItem: (key: string) => key === "linkr2:locale" ? locale : null },
    });
    for (const kind of ["local", "r2"] as const) {
      const empty = render(fixture(kind, 0));
      const single = render(fixture(kind, 1));
      const selected = render(fixture(kind, 2));
      for (const html of [empty, single, selected]) {
        const header = html.match(/<header\b[^]*?<\/header>/)?.[0] ?? "";
        assert.match(header, /data-window-drag="true"/);
        assert.match(header, /\bh-12\b[^"]*border-b border-border\/60 bg-transparent/);
        assert.match(header, /<h2 class="glass-pill [^"]*\bh-8\b[^"]*rounded-lg/);
        assert.match(header, /<button [^>]*class="glass-pill [^"]*\bsize-8\b[^"]*rounded-lg/);
        assert.ok(header.includes(locale === "en" ? 'aria-label="Close inspector"' : 'aria-label="收起详情栏"'));
        const title = html === selected
          ? (locale === "en" ? "2 selected" : "已选 2 项")
          : (locale === "en" ? "Details" : "详情");
        assert.ok(header.includes(`>${title}</span>`));
        assert.doesNotMatch(header, /\stitle=/);
      }
      assert.ok(empty.includes(locale === "en" ? "No file selected" : "未选中文件"));
      assert.equal(selected.split(locale === "en" ? "2 selected" : "已选 2 项").length, 2);
      assert.ok(selected.includes(locale === "en" ? "Total size" : "总大小"));
      assert.ok(selected.includes("2.0 KB"));
      if (locale === "en") {
        assert.doesNotMatch(empty + selected, /\p{Script=Han}/u);
        assert.ok(selected.includes(kind === "local" ? "Upload and copy links" : "Share selected files"));
      }
      assert.doesNotMatch(empty + selected, /\stitle=/);
    }
  });
}
