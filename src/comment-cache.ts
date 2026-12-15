import type { FullComment } from './douyin-bridge.ts';

export type ReplyState = {
  items: FullComment[];
  cursor: string | null;
  hasMore: boolean;
  loading: boolean;
  loaded: boolean;
  error: string;
};

export type SheetCache = {
  workId: string;
  loaded: boolean;
  fullComments: FullComment[];
  fullCursor: string | null;
  fullHasMore: boolean;
  repliesOpen: Record<string, boolean>;
  replyState: Record<string, ReplyState>;
};

export function mergeUniqueComments(
  existing: readonly FullComment[],
  incoming: readonly FullComment[],
  append: boolean,
): FullComment[] {
  const next = append ? existing.slice() : [];
  const seen = new Set(next.map(comment => comment.id));
  for (const item of incoming) {
    if (!seen.has(item.id)) {
      next.push(item);
      seen.add(item.id);
    }
  }
  return next;
}

/**
 * Bounded LRU store keeping recently viewed or preloaded work comments in memory
 * so switching or reopening a comment sheet renders immediately without re-fetching.
 */
export function createCommentCacheStore(maxEntries = 12) {
  const entries = new Map<string, SheetCache>();

  return {
    get(workId: string): SheetCache | null {
      const hit = entries.get(workId);
      if (!hit) return null;
      entries.delete(workId);
      entries.set(workId, hit);
      return hit;
    },
    set(entry: SheetCache): void {
      entries.delete(entry.workId);
      entries.set(entry.workId, entry);
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
    has(workId: string): boolean {
      return entries.has(workId);
    },
    size(): number {
      return entries.size;
    },
    clear(): void {
      entries.clear();
    },
  };
}
