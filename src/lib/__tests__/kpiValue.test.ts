import assert from "node:assert/strict";
import test from "node:test";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { KpiValue } from "../../components/KpiValue";

test("KPI unit styling preserves precision, signs and rate spacing at both sizes", () => {
  for (const compact of [false, true]) {
    for (const value of ["155 MB", "+1.20 GB", "−2 MB", "0.25/s", "1,234/s", "0 B", "1,234", "—"]) {
      const html = renderToStaticMarkup(h(KpiValue, { value, compact }));
      assert.equal(html.replace(/<[^>]+>/g, ""), value);
      const unit = value.match(/( [KMGT]?B|\/s)$/)?.[0];
      if (unit) {
        assert.ok(html.endsWith(">" + unit + "</span></span>"));
        assert.match(html, compact ? /text-xs/ : /text-\[14px\]/);
      } else {
        assert.equal(html.match(/<span/g)?.length, 1);
      }
    }
  }
});
