import { parseVideoItems, parseVideoList, CommentReadError, type VideoItem, type VideoPage } from '../douyin-bridge.ts';
import type { LibraryImport, LibraryWork } from '../library-format.ts';
import { appendSyncLog, clearSyncLog } from './sync-log.ts';

// Fresh scans follow the profile's own page order. Only a saved checkpoint
// needs a cursor jump. Never advance it across a missing page.
export type SyncStopReason =
  | 'batch_saved'
  | 'renderer_gone'
  | 'completed'
  | 'top_done'
  | 'idle_timeout'
  | 'total_timeout'
  | 'scroll_limit'
  | 'page_gap'
  | 'segment_rotate'
  | 'rate_limit'
  | 'captcha'
  | 'auth'
  | 'restricted'
  | 'cancelled'
  | 'error';

export type SyncEngine = 'direct' | 'scroll' | 'mixed';

export type CapturePage = {
  status: number;
  body: string;
  cursor?: string;
  engine?: 'direct' | 'scroll';
};

export type CaptureDiagnostic = {
  reason: SyncStopReason;
  engine: SyncEngine;
  pages: number;
  hasMore: boolean | null;
  nextCursor: string | null;
  lastStatus: number | null;
  lastStatusCode: string;
  elapsedMs: number;
  detail: string;
};

export type CaptureBatchResult = {
  pages: CapturePage[];
  diagnostic?: Partial<CaptureDiagnostic>;
};

export type CaptureMode = 'top' | 'down' | 'full' | 'resume';
export type SyncTarget = 'likes' | 'favorites' | 'both';
export type CaptureOptions = {
  // Streamed pages may be discarded immediately. The producer can pass its
  // validated result so the consumer never reparses a successful page.
  onPage?: (page: CapturePage, parsed?: VideoPage) => void;
  maxScrolls?: number;
  timeoutMs?: number;
  idleTimeoutMs?: number;
  resumeCursor?: string | null;
  mode?: CaptureMode;
  maxSegmentPages?: number;
};
export type CaptureCollection = (
  kind: 'likes' | 'favorites',
  options?: CaptureOptions,
) => Promise<CapturePage[] | CaptureBatchResult>;

export type SyncProgress = {
  stage: 'likes' | 'favorites';
  received: number;
  pages: number;
  recentItemsPerSecond?: number;
  engine?: 'direct' | 'scroll';
  cursor?: string | null;
  rotating?: boolean;
};

export const AUTO_ROTATE_SEGMENT_PAGES = 80;
export const AUTO_ROTATE_MAX_SEGMENTS = 25;
export const AUTO_ROTATE_DELAY_MS = 600;

export type SegmentOptions = {
  maxSegmentPages?: number;
  rotateDelayMs?: number;
  maxSegments?: number;
};

export type SyncDiagnostic = {
  kind: 'likes' | 'favorites';
  engine: SyncEngine;
  reason: SyncStopReason;
  pages: number;
  items: number;
  hasMore: boolean | null;
  nextCursor: string | null;
  lastStatus: number | null;
  lastStatusCode: string;
  elapsedMs: number;
  avgPageMs: number;
  detail: string;
  at: number;
};

export type SyncCheckpoint = {
  kind: 'likes' | 'favorites';
  orderRun?: number;
  head?: { id: string; observedAt: number };
  resumeCursor: string | null;
  receivedCount: number;
  diagnostic: SyncDiagnostic;
  updatedAt: number;
};

export type SyncExtras = {
  resumeCursor?: { likes?: string | null; favorites?: string | null };
  onBatchSaved?: (checkpoint: SyncCheckpoint) => void | Promise<void>;
  onCheckpoint?: (checkpoint: SyncCheckpoint) => void | Promise<void>;
  previousCheckpoint?: { likes?: SyncCheckpoint | null; favorites?: SyncCheckpoint | null };
};

// Blank cursors are possible on pages without pagination metadata. Compare
// known cursors as strings to preserve long decimal IDs exactly.
export function pageContinuity(expected: string | null, received: string, consumed: ReadonlySet<string>) {
  if (received && consumed.has(received)) return 'duplicate';
  if (expected && received && received !== expected) return 'gap';
  return 'next';
}

const FLUSH_EVERY_PAGES = 10;

// A page cursor is only a possible time boundary, never a per-item timestamp.
// Ignore opaque, increasing or implausible cursors. Likes use milliseconds and
// collections can use microseconds. All displayed ranges are labelled estimates.
function cursorTime(raw: string | null | undefined, now: number) {
  if (!raw || !/^(?:\d{13}|\d{16})$/.test(raw)) return null;
  const ms = Number(raw.slice(0, 13));
  return ms >= Date.UTC(2016, 0, 1) && ms <= now ? ms : null;
}
type CapturedWork = VideoItem & Pick<LibraryWork, 'actionWindow'>;
function toLibraryWork(item: CapturedWork, index: number): LibraryWork {
  return {
    id: item.id,
    title: item.title,
    author: item.author,
    publishedAt: item.publishedAt,
    kind: item.kind,
    coverUrl: item.coverUrl,
    sourceOrder: index,
    ...(item.actionWindow ? { actionWindow: item.actionWindow } : {}),
  };
}

function makeLibraryImport(
  kind: 'likes' | 'favorites',
  items: readonly CapturedWork[],
  exportedAt: number,
  orderRun: number,
  orderBase: number,
): LibraryImport {
  return {
    version: 3,
    exportedAt,
    orderRun,
    source: kind,
    sourceLabel: kind === 'likes' ? '抖音点赞' : '抖音收藏',
    works: items.map((item, idx) => toLibraryWork(item, orderBase + idx)),
    folders: [],
    duplicateRows: 0,
  };
}

function classifyFailure(failure: unknown): { reason: SyncStopReason; statusCode: string; detail: string } {
  if (failure instanceof CommentReadError) {
    const codeMatch = failure.message.match(/status_code=([^，,\s）)]+)/);
    const statusCode = codeMatch ? codeMatch[1] : '';
    if (failure.code === 'auth') return { reason: 'auth', statusCode, detail: failure.message };
    if (failure.code === 'restricted') {
      const isRate = failure.message.includes('429') || failure.message.includes('过于频繁');
      return { reason: isRate ? 'rate_limit' : 'restricted', statusCode, detail: failure.message };
    }
    if (failure.code === 'timeout') return { reason: 'idle_timeout', statusCode, detail: failure.message };
    return { reason: 'error', statusCode, detail: failure.message };
  }
  const msg = failure instanceof Error ? failure.message : String(failure ?? '未知错误');
  if (/取消/.test(msg)) return { reason: 'cancelled', statusCode: '', detail: msg };
  return { reason: 'error', statusCode: '', detail: msg };
}

export function formatSyncReason(reason: SyncStopReason, diagnostic?: Partial<SyncDiagnostic>): string {
  switch (reason) {
    case 'batch_saved':
      return '已保存这一批作品，可从断点继续';
    case 'renderer_gone':
      return '网页渲染进程已退出，本轮同步已停止';
    case 'completed':
      if (diagnostic?.items && diagnostic.items >= 2500 && diagnostic.hasMore === false) {
        return '接口返回 has_more=0（已到底或平台列表在该数量处截断）';
      }
      return '接口返回 has_more=0（已完整扫到底）';
    case 'top_done':
      return '已完成顶部最新页扫描';
    case 'idle_timeout':
      return '等待下一页超时（页面卡顿或响应过慢），可从断点继续';
    case 'total_timeout':
      return '达到单次同步最大时长上限，可从断点继续';
    case 'page_gap':
      return '网页返回的列表不连续，已停在缺页前。请重新更新顶部或从断点继续';
    case 'scroll_limit':
      return '达到单次最大翻页次数上限，可从断点继续';
    case 'segment_rotate':
      return '已达分段上限，正在自动释放网页内存并从断点续连';
    case 'rate_limit':
      return '触发抖音限频（429 / 请求过快），可稍后从断点继续';
    case 'captcha':
      return '触发抖音安全验证/滑块，请在弹出的验证页完成后重试';
    case 'auth':
      return '抖音登录状态失效，重新登录后可继续';
    case 'restricted':
      return '抖音接口风控拦截（返回非 0 状态或 403）';
    case 'cancelled':
      return '已手动取消，已抓数据已保留';
    case 'error':
      return '同步过程中发生网络或解析异常';
  }
}

export function formatSyncDiagnostic(diag: SyncDiagnostic): string {
  const engineLabel = diag.engine === 'direct' ? '直连分页' : diag.engine === 'mixed' ? '直连+滚动' : '页面滚动';
  const secs = Math.max(1, Math.round(diag.elapsedMs / 1000));
  const cursorText = diag.nextCursor ? `，断点游标 ${diag.nextCursor}` : '';
  const statusText = diag.lastStatus ? `，HTTP ${diag.lastStatus}${diag.lastStatusCode ? `/code=${diag.lastStatusCode}` : ''}` : '';
  const reasonText = formatSyncReason(diag.reason, diag);
  const rawDetail = (diag.detail || '').trim();
  const detailText = rawDetail && rawDetail !== reasonText && !reasonText.includes(rawDetail)
    ? ` | ${rawDetail.slice(0, 140)}`
    : '';
  return `${engineLabel} · ${diag.pages} 页 / ${diag.items} 条 · ${secs}s${statusText}${cursorText} · ${reasonText}${detailText}`;
}

async function collectFromCapture(
  capture: CaptureCollection,
  importCollection: (file: LibraryImport) => Promise<unknown>,
  kind: 'likes' | 'favorites',
  onProgress?: (value: SyncProgress) => void,
  mode: CaptureMode = 'down',
  resumeCursor: string | null = null,
  previousCheckpoint: SyncCheckpoint | null = null,
  onCheckpoint?: (checkpoint: SyncCheckpoint) => void | Promise<void>,
  onBatchSaved?: (checkpoint: SyncCheckpoint) => void | Promise<void>,
  shouldStop?: () => boolean,
  segmentOptions?: SegmentOptions,
): Promise<number> {
  const startedAt = Date.now();
  const exportedAt = startedAt;
  let pages = 0;
  let flushedCount = 0;
  let lastValidCursor: string | null = resumeCursor;
  let lastHasMore: boolean | null = null;
  let lastStatus: number | null = null;
  let lastStatusCode = '';
  let lastError: unknown = null;
  let usedDirect = false;
  let usedScroll = false;
  let lastRecentItemsPerSecond: number | undefined;

  const liveSeen = new Set<string>();
  const samples: { at: number; count: number }[] = [];
  const previousCount = mode === 'resume' ? previousCheckpoint?.receivedCount ?? 0 : 0;
  // A pre-upgrade cursor has no run ID. Its tail belongs after legacy rows
  // (run 0), never ahead of them. A top refresh has its own, newer prefix.
  // Keep this clock monotonic even when resuming an older run after a top
  // refresh. Two consecutive scans can otherwise receive the same run ID.
  const scanRevision = Math.max(startedAt, (previousCheckpoint?.updatedAt ?? 0) + 1);
  const orderRun = mode === 'resume' && resumeCursor
    ? previousCheckpoint?.orderRun ?? -1
    : scanRevision;
  let pendingBatch: CapturedWork[] = [];
  let head = previousCheckpoint?.head;
  let importChain = Promise.resolve();

  const enqueueFlush = (nextCursor?: string | null, emitCheckpoint = true) => {
    if (!pendingBatch.length) return;
    const batch = pendingBatch;
    pendingBatch = [];
    const orderBase = previousCount + flushedCount;
    flushedCount += batch.length;
    // Freeze the cursor and counts now. More pages can arrive before SQLite commits.
    const count = flushedCount;
    const at = Date.now();
    const elapsedMs = Math.max(1, at - startedAt);
    const snapshot: SyncCheckpoint | null = emitCheckpoint && onBatchSaved && nextCursor && mode !== 'top' ? {
      kind, orderRun, head, resumeCursor: nextCursor, receivedCount: previousCount + count, updatedAt: Math.max(at, scanRevision),
      diagnostic: {
        kind, reason: 'batch_saved', pages, items: count, hasMore: true, nextCursor,
        engine: usedDirect && usedScroll ? 'mixed' : usedDirect ? 'direct' : 'scroll',
        lastStatus, lastStatusCode, elapsedMs, avgPageMs: Math.round(elapsedMs / pages),
        detail: '', at,
      },
    } : null;
    importChain = importChain.then(async () => {
      await importCollection(makeLibraryImport(kind, batch, exportedAt, orderRun, orderBase));
      if (snapshot) await onBatchSaved?.(snapshot);
    });
  };

  const maxScrolls = mode === 'top' ? 4 : (mode === 'full' || mode === 'resume') ? 1500 : 70;
  const timeoutMs = mode === 'top' ? 55_000 : (mode === 'full' || mode === 'resume') ? 900_000 : 120_000;
  const idleTimeoutMs = mode === 'top' ? 9_000 : (mode === 'full' || mode === 'resume') ? 25_000 : 14_000;
  const canRotate = mode === 'full' || mode === 'resume';
  const maxSegmentPages = canRotate
    ? Math.max(1, Math.floor(segmentOptions?.maxSegmentPages ?? AUTO_ROTATE_SEGMENT_PAGES))
    : 0;
  const rotateDelayMs = Math.max(0, segmentOptions?.rotateDelayMs ?? AUTO_ROTATE_DELAY_MS);
  const maxSegments = Math.max(1, Math.floor(segmentOptions?.maxSegments ?? AUTO_ROTATE_MAX_SEGMENTS));

  const consumePage = (page: CapturePage, parsed?: VideoPage) => {
    pages += 1;
    lastStatus = page.status;
    if (page.engine === 'direct') usedDirect = true;
    else usedScroll = true;

    let items: VideoItem[] = [];
    let nextCursor: string | null = null;
    try {
      const list = parsed ?? parseVideoList(page.body, page.cursor ?? '', page.status);
      lastStatusCode = '0';
      lastHasMore = list.hasMore;
      nextCursor = list.nextCursor;
      if (list.nextCursor) lastValidCursor = list.nextCursor;
      items = list.items;
    } catch {
      // Partial pages without pagination metadata can still contain usable rows.
      try {
        items = parseVideoItems(page.body, page.status);
      } catch (err) {
        lastError = err;
        const classified = classifyFailure(err);
        if (classified.statusCode) lastStatusCode = classified.statusCode;
      }
    }
    const first = pages === 1 && mode !== 'resume' && (!page.cursor || page.cursor === '0');
    const upper = first ? startedAt : cursorTime(page.cursor, startedAt);
    const lower = cursorTime(nextCursor, startedAt);
    const prior = first ? previousCheckpoint?.head : undefined;
    const priorIndex = prior ? items.findIndex(item => item.id === prior.id) : -1;
    if (first && items[0]) head = { id: items[0].id, observedAt: startedAt };
    for (const [index, item] of items.entries()) {
      if (liveSeen.has(item.id)) continue;
      liveSeen.add(item.id);
      // A newly inserted prefix is also bounded by the previous observation.
      const since = prior && index < priorIndex ? Math.max(lower ?? 0, prior.observedAt) : lower;
      if (upper && since && since < upper && (!item.publishedAt || item.publishedAt <= upper)) {
        pendingBatch.push({ ...item, actionWindow: [Math.max(since, item.publishedAt ?? 0), upper] });
      } else pendingBatch.push(item);
    }
    if (pages % FLUSH_EVERY_PAGES === 0) enqueueFlush(nextCursor);
    const now = Date.now();
    samples.push({ at: now, count: liveSeen.size });
    if (samples.length > FLUSH_EVERY_PAGES + 1) samples.shift();
    const span = now - samples[0].at;
    const recentItemsPerSecond = span >= 1000 ? (liveSeen.size - samples[0].count) * 1000 / span : undefined;
    lastRecentItemsPerSecond = recentItemsPerSecond;
    onProgress?.({ stage: kind, received: liveSeen.size, pages, engine: page.engine, cursor: lastValidCursor, recentItemsPerSecond });
  };

  let externalDiag: Partial<CaptureDiagnostic> | undefined;
  let captureFailure: unknown = null;
  let segments = 0;
  let activeMode: CaptureMode = mode;
  let activeResumeCursor: string | null = resumeCursor;

  while (true) {
    segments += 1;
    const segmentStartPages = pages;
    let rawResult: CapturePage[] | CaptureBatchResult;
    captureFailure = null;
    const segmentMaxScrolls = segments === 1 ? maxScrolls : Math.max(1, maxScrolls - pages);
    const segmentTimeoutMs = segments === 1
      ? timeoutMs
      : Math.max(1, timeoutMs - (Date.now() - startedAt));
    try {
      rawResult = await capture(kind, {
        maxScrolls: segmentMaxScrolls,
        timeoutMs: segmentTimeoutMs,
        idleTimeoutMs,
        resumeCursor: activeResumeCursor,
        mode: activeMode,
        onPage: consumePage,
        ...(maxSegmentPages > 0 ? { maxSegmentPages } : {}),
      });
    } catch (err) {
      captureFailure = err;
      rawResult = { pages: [] };
    }

    const captured = Array.isArray(rawResult) ? rawResult : rawResult.pages;
    const segDiag = Array.isArray(rawResult) ? undefined : rawResult.diagnostic;

    // Older producers may only return a batch. Never replay streamed pages.
    if (pages === segmentStartPages) {
      for (const page of captured) consumePage(page);
    }

    const segmentPages = pages - segmentStartPages;
    const stopped = Boolean(shouldStop?.());
    const segReason = segDiag?.reason;
    const segHasMore = segDiag?.hasMore ?? lastHasMore;
    const segNextCursor = segDiag?.nextCursor ?? (segHasMore === false ? null : lastValidCursor);
    const shouldRotate = canRotate
      && !captureFailure
      && !stopped
      && segReason === 'segment_rotate'
      && segHasMore !== false
      && Boolean(segNextCursor)
      && segmentPages > 0
      && segments < maxSegments;

    if (shouldRotate && segNextCursor) {
      // 1. Write works first and wait for the whole import chain to finish.
      enqueueFlush(segNextCursor, false);
      await importChain;
      // 2. Only after committed writes may the checkpoint advance.
      const at = Date.now();
      const elapsedMs = Math.max(1, at - startedAt);
      const rotateDiag: SyncDiagnostic = {
        kind,
        engine: usedDirect && usedScroll ? 'mixed' : usedDirect ? 'direct' : 'scroll',
        reason: 'segment_rotate',
        pages,
        items: liveSeen.size,
        hasMore: true,
        nextCursor: segNextCursor,
        lastStatus,
        lastStatusCode,
        elapsedMs,
        avgPageMs: pages > 0 ? Math.round(elapsedMs / pages) : 0,
        detail: '',
        at,
      };
      const rotateCheckpoint: SyncCheckpoint = {
        kind,
        orderRun, head,
        resumeCursor: segNextCursor,
        receivedCount: previousCount + flushedCount,
        diagnostic: rotateDiag,
        updatedAt: Math.max(at, scanRevision),
      };
      await onBatchSaved?.(rotateCheckpoint);
      await onCheckpoint?.(rotateCheckpoint);
      appendSyncLog(`auto_rotate[${kind}] segment=${segments} pages=${pages} received=${previousCount + flushedCount} cursor=${segNextCursor}`);
      onProgress?.({
        stage: kind,
        received: liveSeen.size,
        pages,
        engine: usedScroll ? 'scroll' : 'direct',
        cursor: segNextCursor,
        recentItemsPerSecond: lastRecentItemsPerSecond,
        rotating: true,
      });
      if (rotateDelayMs > 0) {
        await new Promise<void>(resolve => setTimeout(resolve, rotateDelayMs));
      }
      if (shouldStop?.()) {
        externalDiag = segDiag ? { ...segDiag, reason: 'cancelled' } : { reason: 'cancelled' };
        break;
      }
      activeMode = 'resume';
      activeResumeCursor = segNextCursor;
      continue;
    }

    externalDiag = canRotate && segReason === 'segment_rotate' && segHasMore === false
      ? (segDiag ? { ...segDiag, reason: 'completed', nextCursor: null } : undefined)
      : segDiag;
    if (stopped && segReason === 'segment_rotate') {
      externalDiag = externalDiag ? { ...externalDiag, reason: 'cancelled' } : { reason: 'cancelled' };
    }
    break;
  }

  enqueueFlush();
  await importChain;

  const elapsedMs = Math.max(1, Date.now() - startedAt, externalDiag?.elapsedMs ?? 0);
  const totalPages = Math.max(pages, externalDiag?.pages ?? 0);
  const engine: SyncEngine = externalDiag?.engine ?? (usedDirect && usedScroll ? 'mixed' : usedDirect ? 'direct' : 'scroll');

  let reason: SyncStopReason = externalDiag?.reason ?? 'completed';
  let detail = externalDiag?.detail ?? '';
  if (captureFailure) {
    const classified = classifyFailure(captureFailure);
    reason = classified.reason;
    if (classified.statusCode) lastStatusCode = classified.statusCode;
    detail = classified.detail;
  } else if (!externalDiag?.reason) {
    if (mode === 'top' && totalPages >= 4 && lastHasMore !== false) reason = 'top_done';
    else if (lastError && !liveSeen.size) {
      const classified = classifyFailure(lastError);
      reason = classified.reason;
      detail = classified.detail;
    } else if (lastHasMore === false) {
      reason = 'completed';
    } else if (lastHasMore === true) {
      reason = mode === 'top' ? 'top_done' : 'idle_timeout';
    }
  }

  const finalHasMore = externalDiag?.hasMore ?? lastHasMore;
  const finalCursor = externalDiag?.nextCursor ?? (finalHasMore === false ? null : lastValidCursor);

  const diagnostic: SyncDiagnostic = {
    kind,
    engine,
    reason,
    pages: totalPages,
    items: liveSeen.size,
    hasMore: finalHasMore,
    nextCursor: finalCursor,
    lastStatus: externalDiag?.lastStatus ?? lastStatus,
    lastStatusCode: externalDiag?.lastStatusCode || lastStatusCode,
    elapsedMs,
    avgPageMs: totalPages > 0 ? Math.round(elapsedMs / totalPages) : 0,
    detail: detail || formatSyncReason(reason, { items: liveSeen.size, hasMore: finalHasMore }),
    at: Date.now(),
  };

  // Preserve deeper cursor when running 'top'; clear cursor only when a non-top run truly finished (has_more=0).
  const nextResumeCursor = mode === 'top'
    ? (previousCheckpoint?.resumeCursor ?? null)
    : finalHasMore === false
      ? null
      : finalCursor;

  const checkpoint: SyncCheckpoint = {
    kind, head,
    orderRun: mode === 'top' && previousCheckpoint?.resumeCursor ? previousCheckpoint.orderRun : orderRun,
    resumeCursor: nextResumeCursor,
    receivedCount: mode === 'top' && previousCheckpoint?.resumeCursor ? previousCheckpoint.receivedCount : previousCount + liveSeen.size,
    diagnostic,
    updatedAt: Math.max(Date.now(), scanRevision),
  };
  await onCheckpoint?.(checkpoint);
  appendSyncLog(`checkpoint kind=${kind} ${formatSyncDiagnostic(diagnostic)}`);

  if (captureFailure) throw captureFailure;

  if (!pages) {
    if (externalDiag?.reason === 'cancelled') throw new Error('已取消更新。');
    if (externalDiag?.reason === 'captcha') {
      throw new CommentReadError('restricted', diagnostic.detail || '抖音触发了安全验证，请完成验证后重试。');
    }
    if (externalDiag?.reason === 'auth') {
      throw new CommentReadError('auth', diagnostic.detail || '登录状态已失效，请重新登录抖音。');
    }
    if (externalDiag?.detail) {
      throw new CommentReadError('empty', externalDiag.detail);
    }
    throw new CommentReadError('empty', kind === 'likes'
      ? '没有捕获到“我的喜欢”数据，请确认已登录抖音后重试。'
      : '没有捕获到“我的收藏”数据，请确认已登录抖音后重试。');
  }
  if (!liveSeen.size && lastError) throw lastError;

  return liveSeen.size;
}

export type SyncResult = { liked: number; saved: number };

export async function syncDouyinLibrary(
  captureCollection: CaptureCollection,
  importCollection: (file: LibraryImport) => Promise<unknown>,
  onProgress?: (value: SyncProgress) => void,
  shouldStop?: () => boolean,
  mode: CaptureMode = 'down',
  target: SyncTarget = 'both',
  extras?: SyncExtras,
  segmentOptions?: SegmentOptions,
): Promise<SyncResult> {
  clearSyncLog();
  appendSyncLog(`syncDouyinLibrary start mode=${mode} target=${target} resumeLikes=${extras?.resumeCursor?.likes ?? '-'} resumeFavs=${extras?.resumeCursor?.favorites ?? '-'}`);
  let liked = 0;
  let saved = 0;

  if (target !== 'favorites') {
    liked = await collectFromCapture(
      captureCollection,
      importCollection,
      'likes',
      onProgress,
      mode,
      extras?.resumeCursor?.likes ?? null,
      extras?.previousCheckpoint?.likes ?? null,
      extras?.onCheckpoint,
      extras?.onBatchSaved,
      shouldStop,
      segmentOptions,
    );
  }
  if (shouldStop?.()) throw new Error('已取消更新。');

  if (target !== 'likes') {
    saved = await collectFromCapture(
      captureCollection,
      importCollection,
      'favorites',
      onProgress,
      mode,
      extras?.resumeCursor?.favorites ?? null,
      extras?.previousCheckpoint?.favorites ?? null,
      extras?.onCheckpoint,
      extras?.onBatchSaved,
      shouldStop,
      segmentOptions,
    );
  }
  if (shouldStop?.()) throw new Error('已取消更新。');

  return { liked, saved };
}
