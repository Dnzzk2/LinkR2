import assert from "node:assert/strict";
import test from "node:test";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { DeleteFileList, type DeleteFileItem } from "../../components/dialogs/DeleteFileList";
import { I18nProvider } from "../i18n";

function render(items: DeleteFileItem[], limit?: number) {
  return renderToStaticMarkup(h(I18nProvider, {
    children: h(DeleteFileList, { items, limit }),
  }));
}

test("delete confirmation bounds long paths inside the list and preserves full accessible names", () => {
  const directory = "studio/设计稿/".repeat(30);
  const name = "final-version-2026-12-25.tar.gz";
  const html = render([{ directory, name, size: 1024 }]);
  assert.match(html, /<ul [^>]*overflow-y-auto[^>]*style="height:3.5rem"/);
  assert.ok(html.includes(`aria-label="${directory}${name}"`));
  assert.match(html, /aria-expanded="false"/);
  assert.equal(html.match(/<ul id="([^"]+)"/)?.[1], html.match(/aria-controls="([^"]+)"/)?.[1]);
  assert.match(html, /1\.0 KB/);
  assert.equal(render([]), "");
});

test("the preview height depends on visible rows, including when later items have long directories", () => {
  const items = [{ name: "one.json" }, { name: "two.md" }, { name: "three", directory: "abc/", isFolder: true }];
  const preview = render(items, 2);
  assert.match(preview, /style="height:5.5rem"/);
  assert.equal(preview.match(/<li /g)?.length, 2);
  assert.doesNotMatch(preview, /abc\/three/);
  assert.match(render(items), /aria-label="abc\/three"/);
});
