import assert from "node:assert/strict";
import test from "node:test";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nProvider } from "../i18n";
import { MarkdownPreview } from "../../components/preview/MarkdownPreview";
import { JsonPreview } from "../../components/preview/JsonPreview";
import { editableMarkdown, markdownImage, parseMarkdown, safeUrl, writeMarkdown } from "../richDocument";

function preview(text: string, json = false) {
  return renderToStaticMarkup(h(I18nProvider, {
    children: h(json ? JsonPreview : MarkdownPreview, { text }),
  }));
}

test("formatted text and GFM blocks survive Markdown serialization", () => {
  const text = "# 标题\n\n**重点** and *emphasis* with ~~strike~~\n\n> Quote\n\n- [x] First\n- [ ] Second\n\n| Name | Size |\n| --- | --- |\n| A | 10 |";
  const output = writeMarkdown(parseMarkdown(text));
  assert.ok(editableMarkdown(output));
  const html = preview(output);
  for (const tag of ["h1", "strong", "em", "del", "blockquote", "li", "table", "td"]) {
    assert.ok(html.includes("<" + tag), tag);
  }
  assert.match(html, /type="checkbox"/);
  assert.doesNotMatch(html, /data-axis="x"|overflow-x-auto/);
});

test("image widths persist in Markdown, with URL parameters and quotes intact", () => {
  const image = markdownImage("https://example.org/x?a=1&b=2", '天空 "Blue"', null, "55%");
  const text = writeMarkdown({ type: "root", children: [{ type: "paragraph", children: [image] }] });
  assert.ok(editableMarkdown(text));
  const html = preview(text);
  assert.match(html, /<img [^>]*width="55%"/);
  assert.match(html, /alt="天空 &quot;Blue&quot;"/);
  assert.match(html, /x\?a=1&amp;b=2/);
  assert.equal(markdownImage("a.png", "", null, null).type, "image");
});

test("unsupported syntax stays in source mode and only a safe image tag renders", () => {
  for (const text of [
    "---\ntitle: Example\n---\n", "[label][ref]\n\n[ref]: https://example.org",
    "footnote[^a]\n\n[^a]: text", "<script>bad()</script>",
    '<img src="a.png" width="150%">', '<img src="a.png" onerror="bad()">',
    '<img src="javascript&#58;bad()" width="40%">',
  ]) {
    assert.equal(editableMarkdown(text), false, text);
    assert.doesNotMatch(preview(text), /<img\b|<script\b/i);
  }
  assert.equal(safeUrl("mailto:user@example.org", true), false);
  assert.equal(safeUrl("images/one.png", true), true);
});

test("JSON trees and invalid JSON both use a vertical-only viewport", () => {
  const long = "x".repeat(500);
  for (const text of [JSON.stringify({ long, items: [1, 2] }), "{" + long]) {
    const html = preview(text, true);
    assert.ok(html.includes(long));
    assert.match(html, /overflow-x-hidden/);
    assert.doesNotMatch(html, /data-axis="x"|overflow-x-auto/);
  }
});
