import type { LocalListing } from "../types";
import { GenerationTracker } from "./listingCache";

// Each mounted directory owns a lifetime, even when A → B → A has the same path.
export class LocalListingRequests {
  private readonly generation = new GenerationTracker();
  active = false;
  readonly spaceId: string;
  readonly subpath: string;

  constructor(spaceId: string, path: string) {
    this.spaceId = spaceId;
    this.subpath = path.split("/").filter(Boolean).join("/");
  }

  activate() { this.active = true; }
  dispose() { this.active = false; this.generation.bump(); }

  async run(read: (space: string, path: string) => Promise<LocalListing>, commit: {
    success: (listing: LocalListing) => void;
    error: (error: unknown) => void;
    done: () => void;
  }) {
    if (!this.active) return;
    const token = this.generation.bump();
    try {
      const result = await read(this.spaceId, this.subpath);
      if (!this.generation.isCurrent(token)) return;
      if (result.space.id !== this.spaceId || (result.exists && result.subpath !== this.subpath)) {
        throw new Error("目录已变化，请刷新。");
      }
      commit.success(result);
    } catch (cause) {
      if (this.generation.isCurrent(token)) commit.error(cause);
    } finally {
      if (this.generation.isCurrent(token)) commit.done();
    }
  }
}
