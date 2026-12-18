import test from "node:test";
import assert from "node:assert/strict";

import { activitySourceBucket, activityTargetLabel } from "../activityMeta";
import type { ActivityEvent } from "../../types";

const event = (patch: Partial<ActivityEvent>): ActivityEvent => ({
  id: "event-1",
  at: "2026-12-18T04:00:00.000Z",
  type: "move",
  status: "success",
  connectionId: "conn-1",
  bucket: "mem",
  ...patch,
});

const t = (key: string) => key;

test("move, copy and rename show old and new keys", () => {
  const moved = event({
    type: "move",
    bucket: "dst",
    key: "out/b.txt",
    sourceBucket: "src",
    sourceKey: "work/a.txt",
  });
  assert.equal(activityTargetLabel(moved, t), "work/a.txt → out/b.txt");
  assert.equal(activitySourceBucket(moved), "src");

  const copied = event({
    type: "copy",
    bucket: "my-files",
    key: "xiake.png",
    sourceBucket: "mem",
    sourceKey: "xiake.png",
  });
  assert.equal(activityTargetLabel(copied, t), "xiake.png");
  assert.equal(activitySourceBucket(copied), "mem");

  const renamed = event({
    type: "rename",
    bucket: "mem",
    key: "Photo/new.png",
    sourceBucket: "mem",
    sourceKey: "new.png",
  });
  assert.equal(activityTargetLabel(renamed, t), "new.png → Photo/new.png");
  assert.equal(activitySourceBucket(renamed), null);
});

test("older records without source metadata keep their original label", () => {
  const oldMove = event({ bucket: "mem", key: "Photo/umbrellas.jpg" });
  assert.equal(activityTargetLabel(oldMove, t), "Photo/umbrellas.jpg");
  assert.equal(activitySourceBucket(oldMove), null);
});
