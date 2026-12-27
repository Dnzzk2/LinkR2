import type { LocalFileEntry, UploadReceipt } from "../types";
import { receiptIdentity, type LocalCloudCheck } from "./localStatus";

const TTL = 5 * 60_000;
const MAX_CHECKS = 2_048;
export const MAX_ACTIVE_CHECKS = 4;
type PendingCheck = {
  result: Promise<LocalCloudCheck>;
  wanted: Set<() => boolean>;
};

function key(receipt: UploadReceipt) {
  return JSON.stringify([
    receiptIdentity(receipt), receipt.uploadId ?? receipt.uploadedAt, receipt.etag ?? null,
  ]);
}

/** Remote observations never authorize a destructive operation or a new link. */
export class ReceiptCheckCache {
  private readonly values = new Map<string, { check: LocalCloudCheck; expires: number }>();
  private readonly pending = new Map<string, PendingCheck>();
  private readonly queue: Array<() => void> = [];
  private running = 0;

  // The limit spans all render generations and directories. A new viewport
  // cannot start four more HEADs while the preceding four are still pending.
  private async schedule(run: () => Promise<LocalCloudCheck>) {
    if (this.running >= MAX_ACTIVE_CHECKS) {
      await new Promise<void>(resume => this.queue.push(resume));
    } else {
      this.running++;
    }
    try {
      return await run();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.running--;
    }
  }

  clear() {
    this.values.clear();
    this.pending.clear();
  }

  invalidate(receipt: UploadReceipt) {
    const id = key(receipt);
    const latest = this.values.get(id);
    if (latest) latest.expires = 0;
    this.pending.delete(id);
  }

  read(receipt: UploadReceipt, now = Date.now()) {
    const hit = this.values.get(key(receipt));
    return hit && hit.expires > now ? hit.check : undefined;
  }

  verify(
    receipt: UploadReceipt,
    run: () => Promise<LocalCloudCheck>,
    now = Date.now(),
    wanted: () => boolean = () => true,
  ) {
    const id = key(receipt);
    const current = this.read(receipt, now);
    if (current) return Promise.resolve(current);
    const pending = this.pending.get(id);
    if (pending) {
      pending.wanted.add(wanted);
      return pending.result;
    }
    const listeners = new Set([wanted]);
    const result: Promise<LocalCloudCheck> = Promise.resolve().then(() => this.schedule(async () => {
      if (this.pending.get(id)?.result !== result || ![...listeners].some(isWanted => isWanted())) {
        return { status: "unknown" };
      }
      return run();
    })).then((check) => {
      if (this.pending.get(id)?.result !== result || check.status === "unknown") return check;
      const previous = this.values.get(id);
      const next = check.paused && previous
        ? { ...previous.check, paused: true, message: check.message }
        : check;
      const ttl = next.paused || next.status === "error" || next.status === "unverified" ? 30_000 : TTL;
      this.values.delete(id);
      this.values.set(id, { check: next, expires: now + ttl });
      if (this.values.size > MAX_CHECKS) this.values.delete(this.values.keys().next().value!);
      return next;
    }).finally(() => {
      if (this.pending.get(id)?.result === result) this.pending.delete(id);
    });
    this.pending.set(id, { result, wanted: listeners });
    return result;
  }
}

export const receiptChecks = new ReceiptCheckCache();

// "Unverified" removes a row as soon as its HEAD completes. Without this
// boundary, every newly exposed row would trigger the next check on its own.
export function verificationScope(
  visible: ReadonlySet<string>,
  unverifiedOnly: boolean,
  requested?: ReadonlySet<string>,
) {
  if (!unverifiedOnly) return visible;
  return new Set([...visible].filter(path => requested?.has(path)));
}

export function visibleChecks(files: LocalFileEntry[], visible: ReadonlySet<string>) {
  return files.filter(file => visible.has(file.relativePath) && !file.metadataPending)
    .flatMap(file => file.uploads.map(receipt => ({
      path: file.relativePath, receipt, receiptId: receiptIdentity(receipt),
    })));
}

export function applyInspections(files: LocalFileEntry[], inspected: LocalFileEntry[]) {
  const byPath = new Map(inspected.map(file => [file.relativePath, file]));
  return files.map(file => {
    const next = byPath.get(file.relativePath);
    return file.metadataPending && next && file.version && next.version === file.version ? next : file;
  });
}
