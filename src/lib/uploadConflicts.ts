/**
 * Upload conflict detection and naming shared by the upload hook and tests.
 *
 * Listing is paginated: the first page of every directory keeps the existing
 * refresh semantics (`refresh: true`), later pages send the token returned by
 * the previous page. A repeated token, or a failed page, aborts the scan so a
 * partial listing is never mistaken for an empty directory.
 */

import { baseOf, parentOf } from "./paths";

export type UploadConflictPolicy = "overwrite" | "skip" | "rename";

export type ObjectListPage = {
  files: Array<{ name: string }>;
  nextToken?: string;
};

export type ObjectPageQuery = (
  prefix: string,
  options: { token?: string; refresh: boolean },
) => Promise<ObjectListPage>;

export type ListDirectoryOptions = {
  /** Pass refresh=true on the first page (default true, matching the hook). */
  refreshFirstPage?: boolean;
};

export type UploadConflictErrorCode = "duplicate-token";

export class UploadConflictError extends Error {
  readonly code: UploadConflictErrorCode;
  readonly prefix: string;

  constructor(
    code: UploadConflictErrorCode,
    message: string,
    details: { prefix: string; cause?: unknown },
  ) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause });
    this.name = "UploadConflictError";
    this.code = code;
    this.prefix = details.prefix;
  }
}

export type DirectoryListing = {
  names: Set<string>;
  /** Number of page requests made for this directory. */
  pages: number;
};

/**
 * Collect every file name in one directory prefix.
 *
 * The caller supplies the page query, so tests can simulate multiple pages and
 * failures without a network client. Tokens already requested are remembered;
 * if the server hands one back again we abort instead of looping forever.
 */
export async function listExistingNames(
  prefix: string,
  query: ObjectPageQuery,
  options: ListDirectoryOptions = {},
): Promise<DirectoryListing> {
  const refreshFirstPage = options.refreshFirstPage ?? true;
  const names = new Set<string>();
  const requestedTokens = new Set<string>();
  let token: string | undefined;
  let pages = 0;

  for (;;) {
    const refresh = pages === 0 && refreshFirstPage;
    const page = await query(prefix, { token, refresh });
    pages += 1;
    for (const file of page.files ?? []) {
      if (file.name) names.add(file.name);
    }

    const nextToken = page.nextToken;
    if (!nextToken) break;
    if (requestedTokens.has(nextToken)) {
      throw new UploadConflictError(
        "duplicate-token",
        `Duplicate pagination token returned while listing ${prefix || "/"}`,
        { prefix },
      );
    }
    requestedTokens.add(nextToken);
    token = nextToken;
  }

  return { names, pages };
}

export type UploadConflictInspection = {
  /** Existing names per directory, keyed by the directory prefix such as `a/`. */
  existing: Map<string, Set<string>>;
  /** Unique candidate paths that either exist remotely or repeat in this batch. */
  conflicts: string[];
  /** Unique candidate paths whose file name already exists remotely. */
  remoteConflicts: string[];
  /** Unique candidate paths that occur more than once in the input. */
  duplicatePaths: string[];
  /** Total number of object-list requests made across every directory. */
  pages: number;
};

/**
 * Inspect every target directory before uploading. Any request failure is
 * propagated to the caller; it must not be interpreted as an empty directory.
 */
export async function inspectUploadConflicts(
  candidates: ReadonlyArray<{ path: string }>,
  query: ObjectPageQuery,
  options: ListDirectoryOptions = {},
): Promise<UploadConflictInspection> {
  const existing = new Map<string, Set<string>>();
  const directories = new Set<string>();
  for (const candidate of candidates) {
    if (!candidate.path) continue;
    directories.add(parentOf(candidate.path));
  }

  let pages = 0;
  for (const dir of directories) {
    const listing = await listExistingNames(dir, query, options);
    existing.set(dir, listing.names);
    pages += listing.pages;
  }

  const inputCounts = new Map<string, number>();
  for (const candidate of candidates) {
    if (!candidate.path) continue;
    inputCounts.set(candidate.path, (inputCounts.get(candidate.path) ?? 0) + 1);
  }

  const remoteConflicts: string[] = [];
  const duplicatePaths: string[] = [];
  const conflicts: string[] = [];
  const seenRemote = new Set<string>();
  const seenDuplicate = new Set<string>();
  const seenConflict = new Set<string>();

  for (const candidate of candidates) {
    if (!candidate.path) continue;
    const dir = parentOf(candidate.path);
    const name = baseOf(candidate.path);
    const remote = existing.get(dir)?.has(name) ?? false;
    const duplicate = (inputCounts.get(candidate.path) ?? 0) > 1;

    if (remote && !seenRemote.has(candidate.path)) {
      seenRemote.add(candidate.path);
      remoteConflicts.push(candidate.path);
    }
    if (duplicate && !seenDuplicate.has(candidate.path)) {
      seenDuplicate.add(candidate.path);
      duplicatePaths.push(candidate.path);
    }
    if ((remote || duplicate) && !seenConflict.has(candidate.path)) {
      seenConflict.add(candidate.path);
      conflicts.push(candidate.path);
    }
  }

  return { existing, conflicts, remoteConflicts, duplicatePaths, pages };
}

export type PlannedUpload<T> = {
  candidate: T;
  dir: string;
  name: string;
  path: string;
  renamed: boolean;
};

export type SkippedUpload<T> = {
  candidate: T;
  path: string;
  reason: "remote-conflict" | "duplicate";
};

export type UploadPlan<T> = {
  uploads: PlannedUpload<T>[];
  skipped: SkippedUpload<T>[];
  renamedCount: number;
  skippedRemoteCount: number;
  skippedDuplicateCount: number;
};

/** First `stem (n)ext` name not present in `taken`. */
/** Bytes that will actually be uploaded after Skip/duplicate decisions. */
export function plannedUploadBytes<T extends { file: { size: number } }>(
  plan: UploadPlan<T>,
): number {
  return plan.uploads.reduce(
    (total, upload) => total + upload.candidate.file.size,
    0,
  );
}

export function nextAvailableName(name: string, taken: ReadonlySet<string>): string {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : "";
  let index = 1;
  let candidate = `${stem} (${index})${extension}`;
  while (taken.has(candidate)) {
    index += 1;
    candidate = `${stem} (${index})${extension}`;
  }
  return candidate;
}

/**
 * Decide which inputs are uploaded and under which final name.
 *
 * - skip: skip remote duplicates and every duplicate input except one.
 * - overwrite: overwrite remote names, but still upload only one copy of a
 *   repeated input path (the last one, matching the old Map behaviour).
 * - rename: upload every input, renaming against remote names and names
 *   already assigned to this batch so every resulting key is unique.
 *
 * The last input wins for repeated paths under skip/overwrite; duplicates are
 * reported as skipped instead of being silently merged by a Map.
 */
export function planUpload<T extends { path: string }>(
  candidates: ReadonlyArray<T>,
  existing: ReadonlyMap<string, ReadonlySet<string>>,
  policy: UploadConflictPolicy,
): UploadPlan<T> {
  const inputCounts = new Map<string, number>();
  const lastIndexByPath = new Map<string, number>();
  candidates.forEach((candidate, index) => {
    inputCounts.set(candidate.path, (inputCounts.get(candidate.path) ?? 0) + 1);
    lastIndexByPath.set(candidate.path, index);
  });

  const takenByDir = new Map<string, Set<string>>();
  const takenFor = (dir: string): Set<string> => {
    let taken = takenByDir.get(dir);
    if (!taken) {
      taken = new Set(existing.get(dir) ?? []);
      takenByDir.set(dir, taken);
    }
    return taken;
  };

  const uploads: PlannedUpload<T>[] = [];
  const skipped: SkippedUpload<T>[] = [];
  let renamedCount = 0;
  let skippedRemoteCount = 0;
  let skippedDuplicateCount = 0;

  candidates.forEach((candidate, index) => {
    const dir = parentOf(candidate.path);
    const name = baseOf(candidate.path);
    const repeatedInput = (inputCounts.get(candidate.path) ?? 0) > 1;
    const keepLastInput = lastIndexByPath.get(candidate.path) === index;

    if (policy === "skip") {
      const remote = existing.get(dir)?.has(name) ?? false;
      if (remote) {
        skipped.push({ candidate, path: candidate.path, reason: "remote-conflict" });
        skippedRemoteCount += 1;
        return;
      }
      if (repeatedInput && !keepLastInput) {
        skipped.push({ candidate, path: candidate.path, reason: "duplicate" });
        skippedDuplicateCount += 1;
        return;
      }
      uploads.push({ candidate, dir, name, path: candidate.path, renamed: false });
      return;
    }

    if (policy === "overwrite") {
      if (repeatedInput && !keepLastInput) {
        skipped.push({ candidate, path: candidate.path, reason: "duplicate" });
        skippedDuplicateCount += 1;
        return;
      }
      uploads.push({ candidate, dir, name, path: candidate.path, renamed: false });
      return;
    }

    const taken = takenFor(dir);
    let nextName = name;
    let renamed = false;
    if (taken.has(name)) {
      nextName = nextAvailableName(name, taken);
      renamed = true;
    }
    taken.add(nextName);
    if (renamed) renamedCount += 1;
    uploads.push({
      candidate,
      dir,
      name: nextName,
      path: `${dir}${nextName}`,
      renamed,
    });
  });

  return {
    uploads,
    skipped,
    renamedCount,
    skippedRemoteCount,
    skippedDuplicateCount,
  };
}
