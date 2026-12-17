import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUTO_ROTATE_SEGMENT_PAGES,
  formatSyncDiagnostic,
  formatSyncReason,
  pageContinuity,
  syncDouyinLibrary,
  type CaptureBatchResult,
  type CapturePage,
  type SyncCheckpoint,
  type SyncProgress,
} from '../src/mobile/sync-library.ts';
import type { LibraryImport } from '../src/library-format.ts';
import { parseVideoList } from '../src/douyin-bridge.ts';
import {
  appendSyncLog,
  clearSyncLog,
  hydrateSyncLog,
  readSyncLogLines,
  readSyncLogText,
  sanitizeBodyPreview,
  subscribeSyncLog,
} from '../src/mobile/sync-log.ts';

function page(ids: string[], opts?: { hasMore?: number; cursor?: string }): string {
  return JSON.stringify({
    status_code: 0,
    has_more: opts?.hasMore ?? 0,
    max_cursor: opts?.cursor ?? '0',
    aweme_list: ids.map((id) => ({
      aweme_id: id,
      desc: `video ${id}`,
      create_time: 1690000000,
      author: { nickname: 'a' },
      video: { cover: { url_list: ['https://p3.douyinpic.com/c.jpeg'] } },
    })),
  });
}

test('syncDouyinLibrary captures likes/favourites pages, dedupes and merges them', async () => {
  const captured: string[] = [];
  const capture = async (kind: 'likes' | 'favorites'): Promise<CapturePage[]> => {
    captured.push(kind);
    if (kind === 'likes') {
      return [
        { status: 200, body: page(['7300000000000000001', '7300000000000000002']) },
        { status: 200, body: page(['7300000000000000002', '7300000000000000003']) },
      ];
    }
    return [{ status: 200, body: page(['7400000000000000001']) }];
  };

  const imports: LibraryImport[] = [];
  const result = await syncDouyinLibrary(capture, async (file) => { imports.push(file); });

  assert.deepEqual(result, { liked: 3, saved: 1 });
  assert.deepEqual(captured, ['likes', 'favorites']);
  assert.equal(imports.length, 2);
  assert.equal(imports[0].source, 'likes');
  assert.equal(imports[0].works.length, 3);
  assert.equal(imports[1].source, 'favorites');
  assert.equal(imports[1].works.length, 1);
});

test('streamed pages are parsed once and flushed in order without returning any bodies', async () => {
  const imports: LibraryImport[] = [];
  const checkpoints: SyncCheckpoint[] = [];
  const result = await syncDouyinLibrary(async (_, opts) => {
    for (let i = 1; i <= 101; i++) {
      const cursor = String(i - 1);
      const parsed = parseVideoList(page([String(i), String(i + 1)], { hasMore: 1, cursor: String(i) }), cursor);
      opts!.onPage!({ status: 200, cursor, get body(): string { throw new Error('reparsed'); } }, parsed);
    }
    return { pages: [], diagnostic: { reason: 'idle_timeout' } };
  }, async file => { imports.push(file); }, undefined, undefined, 'full', 'favorites', {
    onCheckpoint: cp => { checkpoints.push(cp); },
  });
  assert.deepEqual(result, { liked: 0, saved: 102 });
  assert.equal(imports.length, 11);
  assert.deepEqual(imports.flatMap(f => f.works.map(w => [w.id, w.sourceOrder])),
    Array.from({ length: 102 }, (_, i) => [String(i + 1), i]));
  assert.equal(checkpoints[0].resumeCursor, '101');
  assert.equal(checkpoints[0].diagnostic.pages, 101);
});

test('streamed terminal empty page counts as a completed scan', async () => {
  const result = await syncDouyinLibrary(async (_, opts) => {
    opts!.onPage!({ status: 200, body: page([]) });
    return { pages: [] };
  }, async () => { assert.fail('unexpected write'); }, undefined, undefined, 'full', 'likes');
  assert.deepEqual(result, { liked: 0, saved: 0 });
});

test('recent speed excludes page startup and uses unique works in the last ten intervals', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const speeds: (number | undefined)[] = [];
  await syncDouyinLibrary(async (_, opts) => {
    t.mock.timers.tick(20000);
    for (let i = 1; i <= 12; i++) {
      t.mock.timers.tick(i <= 2 ? 5000 : 1000);
      opts!.onPage!({ status: 200, body: page([String(i), String(i + 1)]) });
    }
    return { pages: [] };
  }, async () => {}, progress => speeds.push(progress.recentItemsPerSecond), undefined, 'full', 'likes');
  assert.equal(speeds[0], undefined);
  assert.equal(speeds[1], 0.2);
  assert.equal(speeds.at(-1), 1);
});

test('a renderer exit commits the partial batch and checkpoints only written rows', async () => {
  const writes: string[] = [];
  const snapshots: SyncCheckpoint[] = [];
  const record = (cp: SyncCheckpoint) => {
    snapshots.push(cp);
    writes.push(`${cp.diagnostic.reason}:${cp.receivedCount}:${cp.resumeCursor}`);
  };
  const result = await syncDouyinLibrary(async (_, opts) => {
    for (let i = 1; i <= 23; i++) {
      opts!.onPage!({ status: 200, engine: 'scroll', body: page([String(i)], { hasMore: 1, cursor: String(i + 100) }) });
    }
    return { pages: [], diagnostic: { reason: 'renderer_gone' } };
  }, async file => {
    await Promise.resolve();
    writes.push(`write:${file.works.length}`);
  }, undefined, undefined, 'full', 'likes', { onBatchSaved: record, onCheckpoint: record });
  assert.deepEqual(result, { liked: 23, saved: 0 });
  assert.deepEqual(writes, ['write:10', 'batch_saved:10:110', 'write:10', 'batch_saved:20:120', 'write:3', 'renderer_gone:23:123']);
  assert.deepEqual(snapshots.map(cp => cp.diagnostic.pages), [10, 20, 23]);
  assert.match(formatSyncDiagnostic(snapshots[2].diagnostic), /渲染进程已退出/);
});

test('failed database writes never advance a checkpoint beyond committed rows', async () => {
  const saved: number[] = [];
  const remember = (cp: SyncCheckpoint) => { saved.push(cp.receivedCount); };
  await assert.rejects(syncDouyinLibrary(async (_, opts) => {
    for (let i = 1; i <= 21; i++) {
      opts!.onPage!({ status: 200, body: page([String(i)], { hasMore: 1, cursor: String(i) }) });
    }
    return { pages: [] };
  }, async file => {
    if (file.works[0].sourceOrder === 10) throw new Error('disk full');
  }, undefined, undefined, 'full', 'likes', { onBatchSaved: remember, onCheckpoint: remember }), /disk full/);
  assert.deepEqual(saved, [10]);
});

test('syncDouyinLibrary surfaces a 403 Sign Invalid body as a rejection', async () => {
  const capture = async (kind: 'likes' | 'favorites'): Promise<CapturePage[]> => {
    if (kind === 'likes') return [{ status: 403, body: JSON.stringify({ status_code: 0, status_msg: 'Blocked by ArgusSecurityPlugin Sign Invalid' }) }];
    return [{ status: 200, body: page(['1']) }];
  };
  await assert.rejects(() => syncDouyinLibrary(capture, async () => {}), /被拒绝/);
});

test('syncDouyinLibrary refuses when nothing was captured', async () => {
  const capture = async (): Promise<CapturePage[]> => [];
  await assert.rejects(() => syncDouyinLibrary(capture, async () => {}), /没有捕获到/);
});

test('syncDouyinLibrary supports separate likes/favorites sync and full end-to-end scan', async () => {
  const calls: Array<{ kind: 'likes' | 'favorites'; maxScrolls?: number; timeoutMs?: number }> = [];
  const capture = async (kind: 'likes' | 'favorites', options?: { maxScrolls?: number; timeoutMs?: number }): Promise<CapturePage[]> => {
    calls.push({ kind, maxScrolls: options?.maxScrolls, timeoutMs: options?.timeoutMs });
    return [{ status: 200, body: page([kind === 'likes' ? '7300000000000000010' : '7400000000000000020']) }];
  };
  const imports: LibraryImport[] = [];

  const likesOnly = await syncDouyinLibrary(capture, async (file) => { imports.push(file); }, undefined, undefined, 'full', 'likes');
  assert.deepEqual(likesOnly, { liked: 1, saved: 0 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].kind, 'likes');
  assert.equal(calls[0].maxScrolls, 1500);
  assert.equal(calls[0].timeoutMs, 900_000);

  const favOnly = await syncDouyinLibrary(capture, async (file) => { imports.push(file); }, undefined, undefined, 'top', 'favorites');
  assert.deepEqual(favOnly, { liked: 0, saved: 1 });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].kind, 'favorites');
  assert.equal(calls[1].maxScrolls, 4);
});

test('syncDouyinLibrary flushes batches incrementally and saves resumable checkpoint + diagnostic', async () => {
  const checkpoints: SyncCheckpoint[] = [];
  const imports: LibraryImport[] = [];

  // 12 pages interrupted at page 12 with rate_limit while has_more=1 and cursor=1700000000999
  const capture = async (kind: 'likes' | 'favorites', options?: { onPage?: (p: CapturePage) => void; resumeCursor?: string | null; mode?: string }): Promise<CaptureBatchResult> => {
    const pages: CapturePage[] = [];
    for (let i = 1; i <= 12; i++) {
      const p: CapturePage = {
        status: 200,
        engine: 'direct',
        cursor: i === 1 ? '0' : `17000000000${i - 1}`,
        body: page([`7300000000000000${String(i).padStart(3, '0')}`], { hasMore: 1, cursor: `1700000000${String(i).padStart(3, '0')}` }),
      };
      pages.push(p);
      options?.onPage?.(p);
    }
    return {
      pages,
      diagnostic: {
        reason: 'rate_limit',
        engine: 'direct',
        pages: 12,
        hasMore: true,
        nextCursor: '1700000000012',
        lastStatus: 429,
        elapsedMs: 4200,
      },
    };
  };

  const firstRun = await syncDouyinLibrary(
    capture,
    async (file) => { imports.push(file); },
    undefined,
    undefined,
    'full',
    'likes',
    { onCheckpoint: (cp) => { checkpoints.push(cp); } },
  );

  assert.equal(firstRun.liked, 12);
  // Flushed at page 10 (10 items) + final flush (2 items)
  assert.equal(imports.length, 2);
  assert.equal(imports[0].works.length, 10);
  assert.equal(imports[1].works.length, 2);
  assert.equal(checkpoints.length, 1);
  assert.equal(checkpoints[0].resumeCursor, '1700000000012');
  assert.equal(checkpoints[0].receivedCount, 12);
  assert.equal(checkpoints[0].diagnostic.reason, 'rate_limit');
  assert.ok(formatSyncDiagnostic(checkpoints[0].diagnostic).includes('直连分页'));

  // 'top' mode must preserve existing deeper resumeCursor while updating diagnostic
  let seenResumeInTop: string | null | undefined;
  await syncDouyinLibrary(
    async (_k, opts) => {
      seenResumeInTop = opts?.resumeCursor;
      const p: CapturePage = { status: 200, engine: 'scroll', body: page(['7300000000000000999'], { hasMore: 1, cursor: '1700000000900' }) };
      opts?.onPage?.(p);
      return { pages: [p], diagnostic: { reason: 'top_done', engine: 'scroll', hasMore: true, nextCursor: '1700000000900' } };
    },
    async () => {},
    undefined,
    undefined,
    'top',
    'likes',
    { previousCheckpoint: { likes: checkpoints[0] }, onCheckpoint: (cp) => { checkpoints.push(cp); } },
  );
  assert.equal(seenResumeInTop ?? null, null);
  assert.equal(checkpoints[1].resumeCursor, '1700000000012');
  assert.equal(checkpoints[1].receivedCount, 12);

  // 'resume' mode forwards resumeCursor and clears it once has_more=0 completes
  let seenResumeCursor: string | null | undefined;
  await syncDouyinLibrary(
    async (_k, opts) => {
      seenResumeCursor = opts?.resumeCursor;
      const p: CapturePage = { status: 200, engine: 'direct', cursor: opts?.resumeCursor ?? '', body: page(['7300000000000000013'], { hasMore: 0, cursor: '0' }) };
      opts?.onPage?.(p);
      return { pages: [p], diagnostic: { reason: 'completed', engine: 'direct', hasMore: false, nextCursor: null } };
    },
    async () => {},
    undefined,
    undefined,
    'resume',
    'likes',
    {
      resumeCursor: { likes: checkpoints[0].resumeCursor },
      previousCheckpoint: { likes: checkpoints[0] },
      onCheckpoint: (cp) => { checkpoints.push(cp); },
    },
  );
  assert.equal(seenResumeCursor, '1700000000012');
  assert.equal(checkpoints[2].resumeCursor, null);
  assert.equal(checkpoints[2].receivedCount, 13);
  assert.equal(checkpoints[2].diagnostic.reason, 'completed');
});

test('syncDouyinLibrary preserves captcha/detail diagnostics on empty capture and surfaces detail text', async () => {
  const checkpoints: SyncCheckpoint[] = [];
  await assert.rejects(
    () => syncDouyinLibrary(
      async () => ({
        pages: [],
        diagnostic: {
          reason: 'captcha',
          engine: 'scroll',
          pages: 0,
          hasMore: null,
          nextCursor: '1612187334000',
          elapsedMs: 18_000,
          detail: '触发安全验证(验证码)',
        },
      }),
      async () => {},
      undefined,
      undefined,
      'resume',
      'likes',
      {
        resumeCursor: { likes: '1612187334000' },
        onCheckpoint: (cp) => { checkpoints.push(cp); },
      },
    ),
    /触发安全验证/,
  );
  assert.equal(checkpoints.length, 1);
  assert.equal(checkpoints[0].resumeCursor, '1612187334000');
  assert.equal(checkpoints[0].diagnostic.reason, 'captcha');
  const formatted = formatSyncDiagnostic(checkpoints[0].diagnostic);
  assert.ok(formatted.includes('触发安全验证(验证码)'));
});

test('full sync auto-rotates scroll segments after flushing works and keeps progress continuous', async () => {
  const events: string[] = [];
  const progress: SyncProgress[] = [];
  const checkpoints: SyncCheckpoint[] = [];
  const batches: LibraryImport[] = [];
  const calls: Array<{ mode?: string; resumeCursor?: string | null; maxScrolls?: number; timeoutMs?: number; maxSegmentPages?: number }> = [];
  const capture = async (_kind: 'likes' | 'favorites', opts?: {
    mode?: string; resumeCursor?: string | null; maxScrolls?: number; timeoutMs?: number; maxSegmentPages?: number;
    onPage?: (page: CapturePage) => void;
  }): Promise<CaptureBatchResult> => {
    calls.push({ mode: opts?.mode, resumeCursor: opts?.resumeCursor, maxScrolls: opts?.maxScrolls, timeoutMs: opts?.timeoutMs, maxSegmentPages: opts?.maxSegmentPages });
    const segment = calls.length;
    if (segment === 1) {
      opts?.onPage?.({ status: 200, engine: 'scroll', cursor: '1', body: page(['7300000000000000001'], { hasMore: 1, cursor: '2' }) });
      opts?.onPage?.({ status: 200, engine: 'scroll', cursor: '2', body: page(['7300000000000000002'], { hasMore: 1, cursor: '3' }) });
      return { pages: [], diagnostic: { reason: 'segment_rotate', engine: 'scroll', pages: 2, hasMore: true, nextCursor: '3' } };
    }
    opts?.onPage?.({ status: 200, engine: 'scroll', cursor: '3', body: page(['7300000000000000003'], { hasMore: 1, cursor: '4' }) });
    opts?.onPage?.({ status: 200, engine: 'scroll', cursor: '4', body: page(['7300000000000000004'], { hasMore: 0, cursor: '5' }) });
    return { pages: [], diagnostic: { reason: 'completed', engine: 'scroll', pages: 2, hasMore: false, nextCursor: null } };
  };

  const result = await syncDouyinLibrary(
    capture as any,
    async file => {
      batches.push(file);
      events.push(`write:${file.works.length}:${file.works.map(work => work.id).join(',')}`);
      await Promise.resolve();
    },
    value => {
      progress.push(value);
      if (value.rotating) events.push(`progress-rotating:${value.received}:${value.pages}`);
    },
    undefined,
    'full',
    'likes',
    {
      onBatchSaved: cp => { events.push(`batch:${cp.diagnostic.reason}:${cp.receivedCount}:${cp.diagnostic.pages}:${cp.resumeCursor}`); checkpoints.push(cp); },
      onCheckpoint: cp => { events.push(`checkpoint:${cp.diagnostic.reason}:${cp.receivedCount}:${cp.diagnostic.pages}:${cp.resumeCursor}`); checkpoints.push(cp); },
    },
    { maxSegmentPages: 2, rotateDelayMs: 0 },
  );

  assert.deepEqual(result, { liked: 4, saved: 0 });
  assert.deepEqual(batches.flatMap(file => file.works.map(work => work.sourceOrder)), [0, 1, 2, 3]);
  assert.ok(batches[0].orderRun);
  assert.ok(batches.every(file => file.orderRun === batches[0].orderRun));
  assert.ok(checkpoints.every(cp => cp.orderRun === batches[0].orderRun));
  assert.equal(AUTO_ROTATE_SEGMENT_PAGES, 80);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].mode, 'full');
  assert.equal(calls[0].maxSegmentPages, 2);
  assert.equal(calls[1].mode, 'resume');
  assert.equal(calls[1].resumeCursor, '3');
  assert.equal(calls[1].maxSegmentPages, 2);
  assert.ok((calls[1].timeoutMs ?? 0) <= 900_000);
  assert.ok((calls[1].maxScrolls ?? 0) < 1500);

  const firstWrite = events.findIndex(event => event.startsWith('write:'));
  const rotateCheckpoint = events.findIndex(event => event.startsWith('batch:segment_rotate'));
  const rotateProgress = events.indexOf('progress-rotating:2:2');
  assert.ok(firstWrite >= 0 && firstWrite < rotateCheckpoint && rotateCheckpoint < rotateProgress);
  assert.ok(events.includes('checkpoint:segment_rotate:2:2:3'));

  assert.deepEqual(
    progress.filter(value => !value.rotating).map(value => [value.received, value.pages]),
    [[1, 1], [2, 2], [3, 3], [4, 4]],
  );
  const rotating = progress.find(value => value.rotating);
  assert.deepEqual([rotating?.received, rotating?.pages, rotating?.cursor], [2, 2, '3']);

  assert.equal(checkpoints.find(cp => cp.diagnostic.reason === 'segment_rotate')?.resumeCursor, '3');
  const finalCheckpoint = checkpoints.at(-1)!;
  assert.equal(finalCheckpoint.diagnostic.reason, 'completed');
  assert.equal(finalCheckpoint.resumeCursor, null);
  assert.equal(finalCheckpoint.receivedCount, 4);
  assert.match(formatSyncDiagnostic(finalCheckpoint.diagnostic), /已完整扫到底/);
  assert.match(formatSyncReason('segment_rotate'), /自动释放网页内存|分段/);
  assert.ok(readSyncLogLines().some(line => line.includes('auto_rotate[likes]')));
});

test('auto-rotate preserves the checkpoint and cursor when a later segment is cancelled', async () => {
  const checkpoints: SyncCheckpoint[] = [];
  let calls = 0;
  const result = await syncDouyinLibrary(async (_kind, opts) => {
    calls += 1;
    if (calls === 1) {
      opts?.onPage?.({ status: 200, engine: 'scroll', cursor: '1', body: page(['7300000000000000201'], { hasMore: 1, cursor: '2' }) });
      opts?.onPage?.({ status: 200, engine: 'scroll', cursor: '2', body: page(['7300000000000000202'], { hasMore: 1, cursor: '3' }) });
      return { pages: [], diagnostic: { reason: 'segment_rotate', engine: 'scroll', pages: 2, hasMore: true, nextCursor: '3' } };
    }
    opts?.onPage?.({ status: 200, engine: 'scroll', cursor: '3', body: page(['7300000000000000203'], { hasMore: 1, cursor: '4' }) });
    return { pages: [], diagnostic: { reason: 'cancelled', engine: 'scroll', pages: 1, hasMore: true, nextCursor: '4' } };
  }, async () => {}, undefined, undefined, 'full', 'likes', {
    onCheckpoint: cp => { checkpoints.push(cp); },
    onBatchSaved: cp => { checkpoints.push(cp); },
  }, { maxSegmentPages: 2, rotateDelayMs: 0 });

  assert.deepEqual(result, { liked: 3, saved: 0 });
  assert.equal(calls, 2);
  const rotated = checkpoints.find(cp => cp.diagnostic.reason === 'segment_rotate');
  assert.equal(rotated?.resumeCursor, '3');
  assert.equal(rotated?.receivedCount, 2);
  const finalCheckpoint = checkpoints.at(-1)!;
  assert.equal(finalCheckpoint.diagnostic.reason, 'cancelled');
  assert.equal(finalCheckpoint.resumeCursor, '4');
  assert.equal(finalCheckpoint.receivedCount, 3);
});

test('auto-rotate preserves the committed checkpoint and rethrows when segment 2 fails', async () => {
  const checkpoints: SyncCheckpoint[] = [];
  const writes: number[] = [];
  let calls = 0;
  await assert.rejects(syncDouyinLibrary(async (_kind, opts) => {
    calls += 1;
    if (calls === 1) {
      opts?.onPage?.({ status: 200, engine: 'scroll', cursor: '1', body: page(['7300000000000000301'], { hasMore: 1, cursor: '2' }) });
      return { pages: [], diagnostic: { reason: 'segment_rotate', engine: 'scroll', pages: 1, hasMore: true, nextCursor: '2' } };
    }
    throw new Error('network broken');
  }, async file => { writes.push(file.works.length); }, undefined, undefined, 'full', 'likes', {
    onCheckpoint: cp => { checkpoints.push(cp); },
    onBatchSaved: cp => { checkpoints.push(cp); },
  }, { maxSegmentPages: 1, rotateDelayMs: 0 }), /network broken/);

  assert.equal(calls, 2);
  assert.deepEqual(writes, [1]);
  const rotated = checkpoints.find(cp => cp.diagnostic.reason === 'segment_rotate');
  assert.equal(rotated?.resumeCursor, '2');
  assert.equal(rotated?.receivedCount, 1);
  const finalCheckpoint = checkpoints.at(-1)!;
  assert.equal(finalCheckpoint.diagnostic.reason, 'error');
  assert.equal(finalCheckpoint.resumeCursor, '2');
  assert.equal(finalCheckpoint.receivedCount, 1);
});

test('segment rotation stops on zero-page segments, terminal hasMore, and the segment cap', async () => {
  // Segment 2 returning segment_rotate without pages must not launch segment 3.
  let zeroCalls = 0;
  const zeroCheckpoints: SyncCheckpoint[] = [];
  const zeroResult = await syncDouyinLibrary(async (_kind, opts) => {
    zeroCalls += 1;
    if (zeroCalls === 1) {
      opts?.onPage?.({ status: 200, engine: 'scroll', cursor: '1', body: page(['7300000000000000401'], { hasMore: 1, cursor: '2' }) });
      return { pages: [], diagnostic: { reason: 'segment_rotate', engine: 'scroll', pages: 1, hasMore: true, nextCursor: '2' } };
    }
    return { pages: [], diagnostic: { reason: 'segment_rotate', engine: 'scroll', pages: 0, hasMore: true, nextCursor: '9' } };
  }, async () => {}, undefined, undefined, 'full', 'likes', {
    onCheckpoint: cp => { zeroCheckpoints.push(cp); },
  }, { maxSegmentPages: 1, rotateDelayMs: 0 });
  assert.deepEqual(zeroResult, { liked: 1, saved: 0 });
  assert.equal(zeroCalls, 2);
  assert.equal(zeroCheckpoints.at(-1)?.diagnostic.reason, 'segment_rotate');
  assert.equal(zeroCheckpoints.at(-1)?.receivedCount, 1);

  // maxSegments caps runaway rotation and leaves the cursor resumable.
  let cappedCalls = 0;
  const cappedCheckpoints: SyncCheckpoint[] = [];
  const capped = await syncDouyinLibrary(async (_kind, opts) => {
    cappedCalls += 1;
    const cursor = String(cappedCalls);
    const next = String(cappedCalls + 1);
    opts?.onPage?.({ status: 200, engine: 'scroll', cursor, body: page([`73000000000000005${String(cappedCalls).padStart(2, '0')}`], { hasMore: 1, cursor: next }) });
    return { pages: [], diagnostic: { reason: 'segment_rotate', engine: 'scroll', pages: 1, hasMore: true, nextCursor: next } };
  }, async () => {}, undefined, undefined, 'full', 'likes', {
    onCheckpoint: cp => { cappedCheckpoints.push(cp); },
  }, { maxSegmentPages: 1, rotateDelayMs: 0, maxSegments: 2 });
  assert.equal(cappedCalls, 2);
  assert.deepEqual(capped, { liked: 2, saved: 0 });
  const finalCheckpoint = cappedCheckpoints.at(-1)!;
  assert.equal(finalCheckpoint.diagnostic.reason, 'segment_rotate');
  assert.equal(finalCheckpoint.resumeCursor, '3');
  assert.equal(finalCheckpoint.receivedCount, 2);

  // A segment_rotate diagnostic that also says has_more=0 is a completed scan.
  let terminalCalls = 0;
  const terminalCheckpoints: SyncCheckpoint[] = [];
  const terminal = await syncDouyinLibrary(async (_kind, opts) => {
    terminalCalls += 1;
    if (terminalCalls === 1) {
      opts?.onPage?.({ status: 200, engine: 'scroll', cursor: '1', body: page(['7300000000000000601'], { hasMore: 1, cursor: '2' }) });
      return { pages: [], diagnostic: { reason: 'segment_rotate', engine: 'scroll', pages: 1, hasMore: true, nextCursor: '2' } };
    }
    opts?.onPage?.({ status: 200, engine: 'scroll', cursor: '2', body: page(['7300000000000000602'], { hasMore: 0, cursor: '3' }) });
    return { pages: [], diagnostic: { reason: 'segment_rotate', engine: 'scroll', pages: 1, hasMore: false, nextCursor: '3' } };
  }, async () => {}, undefined, undefined, 'full', 'likes', {
    onCheckpoint: cp => { terminalCheckpoints.push(cp); },
  }, { maxSegmentPages: 1, rotateDelayMs: 0 });
  assert.equal(terminalCalls, 2);
  assert.deepEqual(terminal, { liked: 2, saved: 0 });
  const terminalCheckpoint = terminalCheckpoints.at(-1)!;
  assert.equal(terminalCheckpoint.diagnostic.reason, 'completed');
  assert.equal(terminalCheckpoint.resumeCursor, null);
  assert.equal(terminalCheckpoint.receivedCount, 2);

  // down/top modes never opt into segment rotation even if asked indirectly.
  for (const mode of ['down', 'top'] as const) {
    let modeCalls = 0;
    let seenMaxSegmentPages: number | undefined;
    await syncDouyinLibrary(async (_kind, opts) => {
      modeCalls += 1;
      seenMaxSegmentPages = opts?.maxSegmentPages;
      opts?.onPage?.({ status: 200, engine: 'scroll', cursor: '1', body: page(['7300000000000000701'], { hasMore: 1, cursor: '2' }) });
      return { pages: [], diagnostic: { reason: 'segment_rotate', engine: 'scroll', pages: 1, hasMore: true, nextCursor: '2' } };
    }, async () => {}, undefined, undefined, mode, 'likes', {}, { maxSegmentPages: 1, rotateDelayMs: 0 });
    assert.equal(modeCalls, 1);
    assert.equal(seenMaxSegmentPages, undefined);
  }
});

test('sync-log ring buffer caps at 150 lines, hydrates persisted state, and notifies subscribers', () => {
  clearSyncLog();
  let notifications = 0;
  const unsub = subscribeSyncLog(() => { notifications += 1; });

  for (let i = 1; i <= 165; i += 1) {
    appendSyncLog(`line ${i}`);
  }
  const lines = readSyncLogLines();
  assert.equal(lines.length, 150);
  assert.ok(lines[0].endsWith('line 16'));
  assert.ok(lines[149].endsWith('line 165'));
  assert.equal(notifications, 165);

  unsub();
  clearSyncLog();
  assert.equal(readSyncLogLines().length, 0);

  hydrateSyncLog(JSON.stringify('[10:00:00.000] first\n[10:00:01.000] second'));
  assert.deepEqual(readSyncLogLines(), ['[10:00:00.000] first', '[10:00:01.000] second']);
  // Does not overwrite non-empty in-memory logs
  hydrateSyncLog('ignored');
  assert.equal(readSyncLogLines().length, 2);
  assert.ok(readSyncLogText().includes('second'));

  clearSyncLog();
  assert.equal(sanitizeBodyPreview('  hello\n\tworld   test  ', 12), 'hello world');
});

test('detects a skipped second page before accepting entries or replacing the last valid checkpoint', async () => {
  const consumed = new Set(['0']);
  const expected = '1796974001000';
  assert.equal(pageContinuity(null, '0', new Set()), 'next');
  assert.equal(pageContinuity(expected, '0', consumed), 'duplicate');
  assert.equal(pageContinuity(expected, expected, consumed), 'next');
  assert.equal(pageContinuity(expected, '1796691971000', consumed), 'gap');
  assert.equal(pageContinuity('9007199254740992', '9007199254740993', consumed), 'gap');
  const saved: SyncCheckpoint[] = [];
  const works: string[] = [];
  await syncDouyinLibrary(async () => ({
    pages: [{ status: 200, cursor: '0', body: page(['101', '102'], { hasMore: 1, cursor: expected }) }],
    diagnostic: { reason: 'page_gap', nextCursor: expected, hasMore: true },
  }), async f => { works.push(...f.works.map(w => w.id)); }, undefined, undefined, 'full', 'likes', {
    onCheckpoint: cp => { saved.push(cp); },
  });
  assert.deepEqual(works, ['101', '102']);
  assert.equal(saved[0].resumeCursor, expected);
  assert.equal(saved[0].receivedCount, 2);
  assert.match(formatSyncDiagnostic(saved[0].diagnostic), /不连续/);
});
