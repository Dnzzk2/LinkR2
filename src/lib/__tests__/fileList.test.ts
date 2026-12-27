import assert from "node:assert/strict";
import test from "node:test";
import { createElement as h, type ComponentProps, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { AppHeader } from "../../components/AppHeader";
import { LocalSpaceListView } from "../../components/LocalSpaceListView";
import {
  LocalSpaceWorkspaceProvider,
  type LocalSpaceWorkspace,
} from "../../components/LocalSpaceWorkspaceContext";
import { ObjectsGrid } from "../../components/ObjectsGrid";
import { TooltipProvider } from "../../components/ui/tooltip";
import { I18nProvider } from "../i18n";

function noop() {}
function render(child: ReactElement) {
  return renderToStaticMarkup(h(I18nProvider, {
    children: h(TooltipProvider, null, child),
  }));
}

const files = ["a.png", "b.txt"].map(name => ({
  name, key: "work/" + name, lastModified: "2026-12-25T09:00:00Z", size: 2048,
}));
const sort = { field: "name", dir: "asc" } as const;
const selected = new Set([files[0].key]);

function localTable(entries = files) {
  const localFiles = entries.map(file => ({
    ...file, relativePath: file.key, contentType: "", uploads: [],
  }));
  const value: LocalSpaceWorkspace = {
    content: {
      space: { name: "Design", id: "s", rootPath: "/design", exists: true, createdAt: "" },
      subpath: "work", files: localFiles, statusByPath: new Map(),
      folders: [{ name: "Archive", relativePath: "work/Archive" }],
      listing: null, error: null, loading: false, hasActiveFilter: false,
    },
    view: {
      viewMode: "list", sort, masonrySize: 0, onCanvasScroll: noop,
      sortLabels: { manual: "", name: "", modified: "", size: "", type: "" },
      setQuery: noop, setCloudFilter: noop, setViewMode: noop, updateSortField: noop,
      setPreviewIndex: noop, clearFilters: noop, openNewFolder: noop, openImportPicker: noop, refresh: noop,
    },
    selection: {
      selected, focusedKey: null, allSelected: false, someSelected: true,
      selectedFiles: [localFiles[0]], allSelectedUploaded: false,
      inlineRenamePath: null, inlineRenameDraft: "", inlineRenameBusy: false,
      setSelected: noop, setFocusedKey: noop, setInlineRenamePath: noop, setInlineRenameDraft: noop,
      toggleSelect: noop, cancelPendingClick: noop, prepareForDoubleClick: noop,
      handleFileSelectClick: noop, handleFolderSelectClick: noop, commitInlineRename: noop,
    },
    drag: {
      dropFolderTarget: null, draggingPaths: new Set(), reorderDropTarget: null,
      startLocalDrag: noop, endLocalDrag: noop, handleFileDragOver: noop, handleFileDragLeave: noop,
      handleFileDrop: noop, startLocalFolderDrag: noop, handleFolderDragOver: noop,
      handleFolderDragLeave: noop, handleFolderDrop: noop,
    },
    canvas: {
      canvasRef: { current: null }, gridContainerRef: { current: null }, windowRef: { current: null },
      inlineRenameInputRef: { current: null }, anchorFileKeyRef: { current: null },
      fileInputRef: { current: null }, itemRefs: { current: new Map() },
      suppressNextClickRef: { current: false }, marqueeBox: null, marqueePortalHost: null,
    },
    actions: {
      openInspector: noop, inspectFile: noop, onSubpathChange: noop, openMoveDialog: noop,
      openRename: noop, duplicateEntry: noop, requestDeleteFiles: noop, requestDeleteFolder: noop,
      handleCopyCloudLink: noop, openPromoteDialog: noop, openExternalUrl: noop, revealLocalEntry: noop,
    },
  };
  return render(h(LocalSpaceWorkspaceProvider, { value, children: h(LocalSpaceListView) }));
}

function cloudTable(overrides: Partial<ComponentProps<typeof ObjectsGrid>> = {}) {
  return render(h(ObjectsGrid, {
    bucket: "Design", connectionId: "r", prefix: "work/", query: "", selected, files,
    folders: [{ name: "Archive", prefix: "work/Archive/" }],
    display: { layout: "list", ...sort }, onDisplayChange: noop,
    onSelectSet: noop, onToggle: noop, onToggleAll: noop, onOpenFolder: noop, onDeleteFolder: noop,
    onDetails: noop, onPreview: noop, onMove: noop, onCopy: noop, onDownload: noop,
    onCopyLink: noop, onCopyMarkdown: noop, onDelete: noop, onClearQuery: noop,
    ...overrides,
  }));
}

test("R2 grid keeps image previews on files only when returning to the parent folder", () => {
  const display = { layout: "grid", ...sort } as const;
  const parent = () => cloudTable({
    display, prefix: "", folders: [{ name: "work", prefix: "work/" }], files: [],
  });
  const before = parent();
  assert.match(before, />work</);
  assert.doesNotMatch(before, /<img\b/);

  const inside = cloudTable({ display, folders: [] });
  assert.match(inside, /<img [^>]*data-preview-key="work\/a\.png"/);
  assert.equal(parent(), before);
});

test("R2 uses the local seven-column layout including the parent row and selected file actions", () => {
  const local = localTable();
  const cloud = cloudTable();
  for (const html of [local, cloud]) {
    assert.match(html, /overflow-clip rounded-xl border border-border\/80 bg-card/);
    assert.equal(html.match(/<th /g)?.length, 7);
    assert.equal(html.match(/<td /g)?.length, 2 + 3 * 7);
    assert.match(html, /colspan="6"/i);
    assert.match(html, /aria-sort="ascending"/);
    assert.match(html, /aria-checked="mixed"/);
    assert.equal(html.match(/aria-selected="true"/g)?.length, 1);
    assert.equal(html.match(/data-size="icon-xs"/g)?.length, 9);
    assert.match(html, / · PNG/);
    assert.match(html, /2\.0 KB/);
    assert.doesNotMatch(html, /\stitle=/);
  }
  const layout = (html: string) => Array.from(
    html.matchAll(/<(tr|td|th|button) [^>]*?class="([^"]+)"/g), m => [m[1], m[2]],
  );
  assert.deepEqual(layout(cloud), layout(local));
  assert.match(local, /仅本地|Local only/);
  assert.match(cloud, /R2 云端|Cloud · R2/);
  assert.match(cloud, /aria-label="(分享链接|Share link)"/);
  assert.doesNotMatch(cloud, /仅本地|Local only/);
});

test("R2 upload rows align with files, while busy files and active transfers stay out of select-all", () => {
  const html = cloudTable({
    busyKeys: new Set([files[1].key]), onCancelUpload: noop,
    uploads: [{ id: "u", key: "work/u.png", name: "u.png", status: "uploading", progress: 0.37, mode: "single" }],
  });
  const header = html.match(/<thead[^]*?<\/thead>/)?.[0] ?? "";
  assert.match(header, /aria-checked="true"/);
  assert.match(html, /<tr [^>]*aria-disabled="true"[^>]*><td [^>]*><button [^>]*disabled=""/);
  const upload = html.match(/<tr [^>]*data-upload-id="u"[^]*?<\/tr>/)?.[0] ?? "";
  assert.equal(upload.match(/<td /g)?.length, 7);
  assert.doesNotMatch(upload, /role="checkbox"/);
  assert.match(upload, /37%/);
  assert.match(upload, /取消上传|Cancel upload/);
});

test("large local and R2 directories keep the original 52px row height and limit initial rendering", () => {
  const many = Array.from({ length: 9999 }, (_, i) => ({
    ...files[0], key: "work/" + i + ".png", name: i + ".png",
  }));
  for (const html of [localTable(many), cloudTable({ files: many })]) {
    assert.match(html, /aria-rowcount="10002"/);
    const rows = html.match(/<tr [^>]*aria-selected="[^"]+"[^>]*>/g) ?? [];
    assert.ok(rows.length > 1 && rows.length <= 181);
    for (const row of rows) assert.match(row, /height:52px/);
  }
});

test("history buttons center both arrows within the same glass pill on local and R2 screens", () => {
  for (const view of ["objects", "local"] as const) {
    const html = render(h(AppHeader, {
      view, themeMode: "system", setThemeMode: noop, setView: noop, bucket: "Design",
      changeBucket: noop, segments: [], goToCrumb: noop, setCommandOpen: noop, connections: [],
      activeConnectionId: "r", changeConnection: async () => {}, buckets: [], refresh: noop,
      loading: false, logout: async () => {}, sidebarOpen: true, onToggleSidebar: noop, onBack: noop,
    }));
    const group = html.match(/<div data-optical-font="system" class="glass-pill [^>]+>.*?<\/div>/)?.[0] ?? "";
    assert.equal(group.match(/<button [^>]*place-items-center[^>]*><svg [^>]*block size-4/g)?.length, 2);
    assert.equal(group.match(/disabled=""/g)?.length, 1);
    assert.doesNotMatch(group, /\stitle=/);
  }
});

test("sorting numeric columns keeps the arrow before the right-aligned header and values", () => {
  for (const field of ["size", "modified"] as const) {
    const html = cloudTable({ display: { layout: "list", field, dir: "desc" } });
    const header = html.match(/<th [^>]*aria-sort="descending"[^>]*>.*?<\/th>/)?.[0] ?? "";
    assert.match(header, /text-right/);
    assert.match(header, /<button [^>]*><svg [^>]*>.*?<\/svg>[^<]+<\/button>/);
    const row = html.match(/<tr [^>]*aria-selected="true"[^>]*>.*?<\/tr>/)?.[0] ?? "";
    const cells = Array.from(row.matchAll(/<td [^>]*>.*?<\/td>/g), match => match[0]);
    for (const cell of cells.slice(4, 6)) {
      assert.match(cell, /text-right/);
      assert.match(cell, /font-mono/);
      assert.match(cell, /tabular-nums/);
    }
    assert.match(cells[4], />2\.0 KB</);
    assert.match(cells[5], /\d{2}:\d{2}/);
  }
});
