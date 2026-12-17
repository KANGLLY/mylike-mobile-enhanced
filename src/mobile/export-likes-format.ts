import type { LibraryImport } from '../library-format.ts';

// Build a JSON file in the exact "mylike.library" schema the desktop MyLike
// app imports (likes = version 2, order desktop-liked, source douyin.likes).
// Pure module (no React Native imports) so it can be unit-tested with node:test.
export type ExportWork = {
  id: string;
  title: string;
  author: string;
  publishedAt: number | null;
  kind: string;
  coverUrl: string | null;
};

type ExportItem = {
  id: string;
  title: string;
  author: string;
  kind: string;
  publishedAt: string | null;
  coverUrl: string | null;
};

export function buildLikesLibrary(works: ExportWork[], now: number = Date.now()): string {
  return buildCollectionLibrary(works, null, now);
}

export function buildCollectionLibrary(works: ExportWork[], folders: LibraryImport['folders'] | null, now = Date.now()): string {
  const seen = new Set<string>();
  const items: ExportItem[] = [];
  for (const work of works) {
    if (!/^\d{1,30}$/.test(work.id) || seen.has(work.id)) continue;
    seen.add(work.id);
    const kind = work.kind === 'gallery' || work.kind === 'live-gallery' ? work.kind : 'video';
    items.push({
      id: work.id,
      title: typeof work.title === 'string' ? work.title : '',
      author: typeof work.author === 'string' ? work.author : '',
      kind,
      publishedAt: work.publishedAt !== null && Number.isFinite(work.publishedAt) ? new Date(work.publishedAt).toISOString() : null,
      coverUrl: work.coverUrl ?? null,
    });
  }
  const favorites = folders !== null;
  const order = new Map(favorites ? items.map((item, index) => [item.id, index] as const) : []);
  const payload = {
    format: 'mylike.library',
    version: favorites ? 3 : 2,
    exportedAt: new Date(now).toISOString(),
    source: favorites ? { label: '抖音收藏', kind: 'douyin.favorites' } : { label: '抖音点赞', kind: 'douyin.likes' },
    order: favorites ? 'desktop-favorites' : 'desktop-liked',
    items,
    folders: (folders ?? []).map(({ id, title, workIds }) => ({
      // Imported folders already have 64 hex digits. Device folders use a
      // local: prefix plus a random 128-bit ID, kept stable across exports.
      id: id.startsWith('local:') ? id.slice(6).padStart(64, '0') : id,
      title,
      workIds: workIds.filter(id => seen.has(id)).sort((a, b) => order.get(a)! - order.get(b)!),
    })),
  };
  return JSON.stringify(payload, null, 2);
}
