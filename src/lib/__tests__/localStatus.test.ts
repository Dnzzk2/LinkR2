import assert from "node:assert/strict";
import test from "node:test";

import type { LocalFileEntry } from "@/types";
import {
  formatLocalStatusSummary,
  isAssociationErrorMessage,
  localMaterialStatus,
  receiptIdentity,
  type LocalCloudCheck,
} from "../localStatus";

const file = (overrides: Partial<LocalFileEntry> = {}): LocalFileEntry => ({
  relativePath: "hero.png",
  name: "hero.png",
  size: 10,
  lastModified: "2026-12-23T00:00:00Z",
  contentType: "image/png",
  uploads: [],
  ...overrides,
});

const receipt = {
  connectionId: "c1",
  bucket: "assets",
  key: "hero.png",
  url: "https://cdn.example/hero.png",
  formattedLink: "https://cdn.example/hero.png",
  isPresigned: false,
  isPublicHost: true,
  uploadedAt: "2026-12-23T00:00:00Z",
};

test("localMaterialStatus distinguishes the five material states", () => {
  assert.equal(localMaterialStatus(file()), "local_only");
  assert.equal(localMaterialStatus(file({ uploads: [receipt] }), [{ status: "ok" }]), "uploaded");
  assert.equal(localMaterialStatus(file({ uploads: [receipt], locallyModified: true })), "locally_modified");
  assert.equal(localMaterialStatus(file({ uploads: [receipt] }), [{ status: "missing" }]), "cloud_missing");
  assert.equal(
    localMaterialStatus(file({ uploads: [{ ...receipt, key: "" }] })),
    "association_error",
  );
});

test("association errors take precedence and transient checks do not claim the cloud object is missing", () => {
  const checks: LocalCloudCheck[] = [
    { status: "error", message: "对应的 R2 连接已不存在。", associationIssue: true },
    { status: "missing" },
  ];
  assert.equal(localMaterialStatus(file({ uploads: [receipt] }), checks), "association_error");
  assert.equal(localMaterialStatus(file({ uploads: [receipt] }), [{ status: "error" }]), "unverified");
  assert.equal(localMaterialStatus(file({ uploads: [receipt] }), [{ status: "checking" }]), "unverified");
  assert.equal(localMaterialStatus(file({ uploads: [receipt] }), [{status: "changed"}]), "cloud_changed");
  assert.equal(localMaterialStatus(file({ uploads: [receipt] })), "unverified");
  assert.equal(isAssociationErrorMessage("对应的 R2 连接已不存在。"), true);
  assert.equal(isAssociationErrorMessage("无法更新云端回执。"), false);
});

test("duplicate and malformed receipts are association errors", () => {
  assert.equal(
    localMaterialStatus(file({ uploads: [receipt, receipt] })),
    "association_error",
  );
  assert.equal(
    localMaterialStatus(file({ uploads: [{ ...receipt, connectionId: "  " }] })),
    "association_error",
  );
});

test("local status summaries include only nonzero categories in consistent order", () => {
  assert.equal(
    formatLocalStatusSummary({
      local_only: 2,
      uploaded: 1,
      locally_modified: 0,
      cloud_changed: 0,
      unverified: 0,
      cloud_missing: 3,
      association_error: 0,
    }),
    "仅本地 2 · 已上传 1 · 云端失效 3",
  );
});

test("receipt identity is unambiguous when fields contain separators", () => {
  assert.notEqual(
    receiptIdentity({ connectionId: "a::b", bucket: "c", key: "d" }),
    receiptIdentity({ connectionId: "a", bucket: "b::c", key: "d" }),
  );
});
