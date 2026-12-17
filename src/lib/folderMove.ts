import type {
  BatchTransferItem,
  BatchTransferResult,
  FileEntry,
} from "../types";
import { batchTransferOutcome, batchTransferResultFromItems } from "./batchTransfer";
import { baseOf, parentOf } from "./paths";
import { nextAvailableName } from "./uploadConflicts";

export type FolderMovePolicy = "keepBoth" | "skip" | "overwrite";

export type FolderMoveFile = Pick<FileEntry, "key" | "name">;

export type FolderMoveCandidate = {
  from: string;
  to: string;
};

export type FolderMoveInspection = {
  /** Candidates that passed the existence check and can enter planning. */
  candidates: FolderMoveCandidate[];
  /** Candidates whose complete destination key already exists. */
  conflicts: FolderMoveCandidate[];
  /** Items that must stop before any write because the query failed. */
  failures: BatchTransferItem[];
};

export type FolderMovePlanItem = FolderMoveCandidate & { ifNoneMatch: boolean };

export type FolderMovePlan = {
  items: FolderMovePlanItem[];
  skipped: FolderMoveCandidate[];
  failures: BatchTransferItem[];
};

export type FolderMoveRunDeps = {
  objectExists: (key: string) => Promise<boolean>;
  transfer: (input: {
    items: FolderMovePlanItem[];
    targetBucket: string;
  }) => Promise<BatchTransferResult>;
  decide: (inspection: FolderMoveInspection) => Promise<FolderMovePolicy | null>;
  /**
   * A single-target request can surface its transport/API error directly
   * (for example 412 PreconditionFailed) instead of treating the batch as
   * ambiguously written. Batch callers leave this false so an interrupted
   * submission becomes review_required.
   */
  rethrowTransferError?: boolean;
};

export type FolderMoveRun = {
  inspection: FolderMoveInspection;
  policy: FolderMovePolicy | null;
  plan: FolderMovePlan;
  skipped: FolderMoveCandidate[];
  skippedCount: number;
  /** Results returned by batches that completed without a transport error. */
  transfers: BatchTransferResult[];
  /** All planned batches in submission order. */
  batches: FolderMovePlanItem[][];
  /** Zero-based index of the batch whose request failed, if any. */
  interruptedBatch: number | null;
  /** Planned items that were never sent after an interruption. */
  notStarted: FolderMovePlanItem[];
  result: BatchTransferResult;
};

export type FolderMoveCounts = {
  success: number;
  failed: number;
  unconfirmed: number;
  skipped: number;
  reviewRequired: number;
  notStarted: number;
};

export const FOLDER_MOVE_BATCH_SIZE = 100;

export type SingleTargetRunDeps = {
  objectExists: (key: string) => Promise<boolean>;
  decide: (inspection: FolderMoveInspection) => Promise<FolderMovePolicy | null>;
  transfer: (input: {
    from: string;
    to: string;
    ifNoneMatch: boolean;
  }) => Promise<BatchTransferResult>;
};

export type SingleTargetRun = {
  inspection: FolderMoveInspection;
  policy: FolderMovePolicy | null;
  plan: FolderMovePlan;
  skippedCount: number;
  result: BatchTransferResult;
};

export type TransferFlowDeps = FolderMoveRunDeps;

export function normalizeFolderPrefix(prefix: string): string {
  if (!prefix) return "";
  return prefix.endsWith("/") ? prefix : `${prefix}/`;
}

function reasonOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * Check a list of complete destination keys (final bucket + full object key)
 * before any copy or delete. A failed query stops only that item; it is never
 * treated as "target does not exist".
 */
export async function inspectTargetConflicts(
  requested: ReadonlyArray<FolderMoveCandidate>,
  objectExists: (key: string) => Promise<boolean>,
): Promise<FolderMoveInspection> {
  const candidates: FolderMoveCandidate[] = [];
  const conflicts: FolderMoveCandidate[] = [];
  const failures: BatchTransferItem[] = [];

  for (const candidate of requested) {
    try {
      if (await objectExists(candidate.to)) {
        candidates.push(candidate);
        conflicts.push(candidate);
      } else {
        candidates.push(candidate);
      }
    } catch (cause) {
      failures.push({
        from: candidate.from,
        to: candidate.to,
        status: "copy_failed",
        error: `无法检查目标是否已存在：${reasonOf(cause)}。已停止该项，未复制或删除任何文件。`,
      });
    }
  }

  return { candidates, conflicts, failures };
}

/**
 * Check the complete destination key (final bucket + full object key) of every
 * dragged file before any copy or delete.
 */
export async function inspectFolderMoveConflicts(
  files: ReadonlyArray<FolderMoveFile>,
  folderPrefix: string,
  objectExists: (key: string) => Promise<boolean>,
): Promise<FolderMoveInspection> {
  return inspectTargetConflicts(
    fileTransferCandidates(files, folderPrefix),
    objectExists,
  );
}

/** Keep-name destinations for files placed in a target directory. */
export function fileTransferCandidates(
  files: ReadonlyArray<FolderMoveFile>,
  folderPrefix: string,
): FolderMoveCandidate[] {
  const prefix = normalizeFolderPrefix(folderPrefix);
  const candidates: FolderMoveCandidate[] = [];
  for (const file of files) {
    const to = `${prefix}${file.name}`;
    if (to !== file.key) candidates.push({ from: file.key, to });
  }
  return candidates;
}

/**
 * Turn an inspection plus the user's decision into concrete destinations.
 *
 * - keepBoth keeps every item and finds the first suffix that is also confirmed
 *   free, avoiding names already planned in this batch.
 * - skip omits conflicted items without touching either object.
 * - overwrite keeps the original destination only for explicitly conflicted
 *   items; every other item still uses a conditional write.
 */
export async function planFolderMove(
  inspection: FolderMoveInspection,
  policy: FolderMovePolicy,
  objectExists: (key: string) => Promise<boolean>,
): Promise<FolderMovePlan> {
  const conflicted = new Set(inspection.conflicts.map((item) => item.from));
  const takenByDir = new Map<string, Set<string>>();
  const takenFor = (dir: string): Set<string> => {
    let taken = takenByDir.get(dir);
    if (!taken) {
      taken = new Set<string>();
      takenByDir.set(dir, taken);
    }
    return taken;
  };
  for (const candidate of inspection.candidates) {
    takenFor(parentOf(candidate.to)).add(baseOf(candidate.to));
  }

  const items: FolderMovePlanItem[] = [];
  const skipped: FolderMoveCandidate[] = [];
  const failures: BatchTransferItem[] = [];

  for (const candidate of inspection.candidates) {
    const conflict = conflicted.has(candidate.from);
    if (conflict && policy === "skip") {
      skipped.push(candidate);
      continue;
    }

    if (conflict && policy === "keepBoth") {
      const dir = parentOf(candidate.to);
      const taken = takenFor(dir);
      let chosen: string | null = null;
      let failure: string | null = null;
      const stem = baseOf(candidate.to);
      for (;;) {
        const nextName = nextAvailableName(stem, taken);
        taken.add(nextName);
        const nextKey = `${dir}${nextName}`;
        try {
          if (await objectExists(nextKey)) continue;
          chosen = nextKey;
          break;
        } catch (cause) {
          failure = `无法确认改名后的目标是否可用：${reasonOf(cause)}。已停止该项，未复制或删除任何文件。`;
          break;
        }
      }
      if (chosen) {
        items.push({ from: candidate.from, to: chosen, ifNoneMatch: true });
      } else {
        failures.push({
          from: candidate.from,
          to: candidate.to,
          status: "copy_failed",
          error: failure ?? "无法为同名文件找到可用的新名称。已停止该项，未复制或删除任何文件。",
        });
      }
      continue;
    }

    items.push({
      from: candidate.from,
      to: candidate.to,
      ifNoneMatch: !(conflict && policy === "overwrite"),
    });
  }

  return { items, skipped, failures };
}

/**
 * Ask the user for a conflict policy only when the inspection actually found
 * conflicts. A null decision is a cancellation: no plan is returned and the
 * caller must not issue any write.
 */
export async function resolveFolderMoveDecision(
  inspection: FolderMoveInspection,
  decide: (inspection: FolderMoveInspection) => Promise<FolderMovePolicy | null>,
  objectExists: (key: string) => Promise<boolean>,
): Promise<{ policy: FolderMovePolicy | null; plan: FolderMovePlan } | null> {
  let policy: FolderMovePolicy | null = null;
  if (inspection.conflicts.length > 0) {
    policy = await decide(inspection);
    if (policy === null) return null;
  }
  const plan = await planFolderMove(
    inspection,
    policy ?? "keepBoth",
    objectExists,
  );
  return { policy, plan };
}

/**
 * Reject every plan item whose destination is shared by another source in the
 * whole plan. This must run before splitting so two same-named sources cannot
 * land in different batches and silently overwrite one another.
 */
export function rejectDuplicateFolderMoveTargets(
  items: ReadonlyArray<FolderMovePlanItem>,
): { items: FolderMovePlanItem[]; failures: BatchTransferItem[] } {
  const groups = new Map<string, FolderMovePlanItem[]>();
  for (const item of items) {
    const group = groups.get(item.to) ?? [];
    group.push(item);
    groups.set(item.to, group);
  }
  const kept: FolderMovePlanItem[] = [];
  const failures: BatchTransferItem[] = [];
  for (const item of items) {
    const group = groups.get(item.to) ?? [];
    if (group.length > 1) {
      const sources = group.map((source) => `\`${source.from}\``).join("、");
      failures.push({
        from: item.from,
        to: item.to,
        status: "copy_failed",
        error: `多个源文件映射到同一目标 \`${item.to}\`：${sources}。已阻止写入与删除，请调整目标目录。`,
      });
    } else {
      kept.push(item);
    }
  }
  return { items: kept, failures };
}

export function splitFolderMoveBatches(
  items: ReadonlyArray<FolderMovePlanItem>,
  limit = FOLDER_MOVE_BATCH_SIZE,
): FolderMovePlanItem[][] {
  if (limit <= 0) throw new Error("批量大小必须大于 0。");
  const batches: FolderMovePlanItem[][] = [];
  for (let offset = 0; offset < items.length; offset += limit) {
    batches.push(items.slice(offset, offset + limit));
  }
  return batches;
}

/**
 * Shared transfer pipeline used by drag-to-folder, menu single-file
 * rename/move/copy and the multi-select batch dialog.
 *
 * `move` is threaded through the entire flow: it selects the result semantics
 * and the activity type, but is never hard-coded. A copy caller passes false
 * all the way to its transfer dependency, which must send a copy request with
 * no source delete; this flow itself never deletes anything.
 *
 * The whole plan is deduplicated before it is split into batches of at most
 * 100 items. If a batch request fails, that batch is marked `review_required`
 * (the request was sent, so its outcome is unknown) and all later batches are
 * marked `not_started`. Neither group is retried automatically.
 *
 * Returning null from `decide` models closing the conflict dialog and leaves
 * both objects untouched.
 */
export async function runTransferFlow(
  candidates: ReadonlyArray<FolderMoveCandidate>,
  targetBucket: string,
  move: boolean,
  deps: FolderMoveRunDeps,
): Promise<FolderMoveRun | null> {
  const inspection = await inspectTargetConflicts(
    candidates,
    deps.objectExists,
  );
  const decision = await resolveFolderMoveDecision(
    inspection,
    deps.decide,
    deps.objectExists,
  );
  if (!decision) return null;
  const { policy, plan } = decision;
  const deduped = rejectDuplicateFolderMoveTargets(plan.items);
  const batches = splitFolderMoveBatches(deduped.items);
  const items: BatchTransferItem[] = [
    ...inspection.failures,
    ...plan.failures,
    ...deduped.failures,
  ];
  const transfers: BatchTransferResult[] = [];
  let interruptedBatch: number | null = null;
  let notStarted: FolderMovePlanItem[] = [];

  for (let index = 0; index < batches.length; index += 1) {
    try {
      const transfer = await deps.transfer({
        items: batches[index],
        targetBucket,
      });
      transfers.push(transfer);
      items.push(...transfer.items);
    } catch (cause) {
      if (deps.rethrowTransferError) throw cause;
      interruptedBatch = index;
      const reason = reasonOf(cause);
      items.push(
        ...batches[index].map((item): BatchTransferItem => ({
          from: item.from,
          to: item.to,
          status: "review_required",
          error: `批量请求中断，目标状态待核对：无法确认是否已写入（${reason}）。请核对目标，不会自动重试。`,
        })),
      );
      notStarted = batches.slice(index + 1).flat();
      items.push(
        ...notStarted.map((item): BatchTransferItem => ({
          from: item.from,
          to: item.to,
          status: "not_started",
          error: "前一批请求中断，该项未执行。",
        })),
      );
      break;
    }
  }

  return {
    inspection,
    policy,
    plan,
    skipped: plan.skipped,
    skippedCount: plan.skipped.length,
    transfers,
    batches,
    interruptedBatch,
    notStarted,
    result: batchTransferResultFromItems(items, move, targetBucket),
  };
}

/** Shared pipeline for keep-name transfers into a directory. */
export async function runFileTransferFlow(
  files: ReadonlyArray<FolderMoveFile>,
  folderPrefix: string,
  targetBucket: string,
  move: boolean,
  deps: TransferFlowDeps,
): Promise<FolderMoveRun | null> {
  return runTransferFlow(
    fileTransferCandidates(files, folderPrefix),
    targetBucket,
    move,
    deps,
  );
}

/** Drag-to-folder is always a move. */
export async function runFolderMoveFlow(
  files: ReadonlyArray<FolderMoveFile>,
  folderPrefix: string,
  targetBucket: string,
  deps: FolderMoveRunDeps,
): Promise<FolderMoveRun | null> {
  return runFileTransferFlow(files, folderPrefix, targetBucket, true, deps);
}

/**
 * The menu-driven rename/move/copy path targets one explicit complete key.
 * It uses the same inspection, conflict policy, suffix probing and
 * `ifNoneMatch` decision as dragging into a folder, preserving the filename
 * the user typed.
 */
export async function runSingleTargetFlow(
  from: string,
  to: string,
  targetBucket: string,
  move: boolean,
  deps: SingleTargetRunDeps,
): Promise<SingleTargetRun | null> {
  return runTransferFlow([{ from, to }], targetBucket, move, {
    objectExists: deps.objectExists,
    decide: deps.decide,
    rethrowTransferError: true,
    transfer: ({ items }) => {
      const item = items[0];
      if (!item) {
        return Promise.resolve(
          batchTransferResultFromItems([], move, targetBucket),
        );
      }
      return deps.transfer({
        from: item.from,
        to: item.to,
        ifNoneMatch: item.ifNoneMatch,
      });
    },
  });
}

export function folderMoveCounts(
  result: BatchTransferResult,
  skippedCount: number,
): FolderMoveCounts {
  const outcome = batchTransferOutcome(result);
  return {
    success: outcome.successCount,
    failed: outcome.copyFailedCount,
    unconfirmed: outcome.deleteUnconfirmedCount,
    skipped: skippedCount,
    reviewRequired: outcome.reviewRequiredCount,
    notStarted: outcome.notStartedCount,
  };
}
