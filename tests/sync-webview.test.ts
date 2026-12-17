import assert from 'node:assert/strict';
import test from 'node:test';
import { createContext, runInContext, runInNewContext } from 'node:vm';
import { parseVideoList } from '../src/douyin-bridge.ts';
import { compactListScript, listLayoutScript, pruneMediaScript, scrollLoopScript } from '../src/mobile/sync-webview.ts';

const compact = runInNewContext(compactListScript + '\ncompactList') as (body: string) => string;

test('bridge projection preserves video, gallery, article, large IDs and both cursor formats', () => {
  const cover = { url_list: ['https://example.org/invalid', 'https://p3.douyinpic.com/cover'] };
  const author = { nickname: '作者', extra: 'x'.repeat(15000) };
  for (const key of ['cursor', 'max_cursor']) {
    const body = JSON.stringify({
      status_code: 0, has_more: 1, [key]: 'next',
      aweme_list: [
        { aweme_id: 'id', author, create_time: 1700000000, video: { origin_cover: cover },
          desc: JSON.stringify({ aweme_id: 1700000000000000 }) },
        { aweme_id: '2', images: [cover, {}] },
        { aweme_id: '3', article_info: { article_title: '文章', fe_data: JSON.stringify({ head_poster_list: cover }) } },
        { aweme_id: '4', video: { cover } },
        null,
      ],
    }).replace('"next"', '7200000000000000001').replace('"id"', '7300000000000000001');
    const small = compact(body);
    assert.ok(small.length < body.length / 10);
    const result = parseVideoList(small, '0');
    assert.deepEqual(result, parseVideoList(body, '0'));
    assert.equal(result.nextCursor, '7200000000000000001');
    assert.equal(result.items[0].id, '7300000000000000001');
    assert.equal(result.items.length, 4);
  }
});

test('errors, incomplete and non-standard responses retain their original diagnostic data', () => {
  for (const body of [
    '<html>error</html>', '{"status_code":1,"has_more":0,"aweme_list":[],"msg":"error"}',
    '{"aweme_list":[]}', '{"has_more":0,"aweme_list":[]}\n$log=abc',
  ]) assert.equal(compact(body), body);
});

test('media cleanup scans once and stops measuring expired or detached nodes', () => {
  let scans = 0, reads = 0, removals = 0;
  const media = (bottom: number) => ({
    nodeType: 1, tagName: 'IMG', isConnected: true,
    matches: () => true, hasAttribute: () => true,
    getBoundingClientRect() { reads++; return { bottom }; },
    removeAttribute() { removals++; },
  });
  const old = media(-900), visible = media(100);
  const body = { nodeType: 1, childElementCount: 2, matches: () => false,
    querySelectorAll() { scans++; return [old, visible]; } };
  let notify: (records: unknown[]) => void;
  class MutationObserver {
    constructor(callback: typeof notify) { notify = callback; }
    observe() {}
  }
  const prune = runInNewContext(pruneMediaScript + '\npruneDom', {
    document: { body }, window: { MutationObserver }, MutationObserver,
  });
  prune();
  assert.equal(removals, 2);
  visible.isConnected = false;
  prune();
  assert.equal(reads, 2);
  notify!([{ type: 'childList', addedNodes: [media(-900)] }, { type: 'attributes', target: old, attributeName: 'src' }]);
  prune();
  assert.equal(reads, 4);
  assert.equal(removals, 6);
  assert.equal(scans, 1);
});

test('scroll container lookup reuses a connected host, detects replacements and limits full scans', () => {
  const ctrl = {};
  const container = () => ({ tagName: 'MAIN', clientHeight: 600, scrollHeight: 1800, isConnected: true });
  const first = container(), next = container();
  let hit: ReturnType<typeof container> | null = first, scans = 0, now = 50000;
  const doc = {
    elementsFromPoint: () => hit ? [hit] : [],
    scrollingElement: { clientHeight: 700, scrollHeight: 2200 },
    querySelectorAll: () => { scans++; return []; },
  };
  const win = { __mylikeLastListAt: now, getComputedStyle: () => ({ overflowY: 'auto' }) };
  const findBox = runInNewContext(listLayoutScript + '\nfindBox', { ctrl, document: doc, window: win, Date: { now: () => now } });
  assert.equal(findBox(), first);
  hit = next;
  assert.equal(findBox(), first);
  first.isConnected = false;
  assert.equal(findBox(), next);
  assert.equal(scans, 0);
  next.isConnected = false;
  hit = null;
  assert.equal(findBox(), null);
  for (let i = 0; i < 4; i++) { now += 1000; findBox(); }
  assert.equal(scans, 1);
  now += 2000;
  findBox();
  assert.equal(scans, 2);
});

test('page text sampling reads only the requested edges and skips hidden branches', () => {
  const edge = runInNewContext(listLayoutScript + '\npageEdge');
  const root: any = { nodeType: 1, nodeName: 'BODY', get innerText() { assert.fail('full layout'); } };
  const children: any[] = [
    { nodeName: 'SCRIPT', firstChild: { nodeType: 3, nodeValue: 'ignored' } },
    { nodeType: 3, nodeValue: 'start' },
    { nodeType: 3, get nodeValue() { assert.fail('read middle'); } },
    { nodeType: 3, nodeValue: 'end' },
    { hidden: true, lastChild: { nodeType: 3, nodeValue: 'ignored' } },
  ];
  children.forEach((node, i) => Object.assign(node, { parentNode: root, previousSibling: children[i-1], nextSibling: children[i+1] }));
  root.firstChild = children[0]; root.lastChild = children.at(-1);
  assert.equal(edge(root, false, 4), 'star');
  assert.equal(edge(root, true, 3), 'end');
});

test('large media queues stay bounded and offscreen cards preserve fractional content height', () => {
  let reads = 0;
  const card = { style: {} as Record<string, string>, matches: () => false, querySelector: () => ({}),
    getBoundingClientRect: () => ({ bottom: -950, height: 201.5 }) };
  const media = Array.from({ length: 250 }, (_, i) => ({
    tagName: 'IMG', isConnected: true,
    getBoundingClientRect() { reads++; return { bottom: i === 249 ? -900 : 0 }; },
    closest: () => card, removeAttribute() {},
  }));
  const body = { nodeType: 1, childElementCount: 250, matches: () => false, querySelectorAll: () => media };
  const CSS = { supports: () => true };
  class MutationObserver { observe() {} }
  const window = { innerHeight: 800, CSS, MutationObserver, getComputedStyle: () => ({
    paddingTop: '8px', paddingBottom: '10px', borderTopWidth: '1px', borderBottomWidth: '1px', transform: 'none',
  }) };
  const prune = runInNewContext(pruneMediaScript + '\npruneDom', { CSS, MutationObserver, window, document: { body } });
  prune();
  assert.equal(reads, 96);
  assert.equal(card.style.contentVisibility, undefined);
  prune(); prune();
  assert.equal(reads, 288);
  assert.equal(card.style.contentVisibility, 'auto');
  assert.equal(card.style.containIntrinsicBlockSize, '181.5px');
});

function scrollHarness(max = 1000) {
  let now = 0;
  let nextTimer = 1;
  const timers = new Map<number, { fn: () => void; at: number; every: number | null }>();
  const schedule = (fn: () => void, ms: number, every: number | null) => {
    const id = nextTimer++;
    timers.set(id, { fn, at: now + Math.max(0, ms || 0), every });
    return id;
  };
  const cancel = (id: number) => { timers.delete(id); };
  const advance = (ms: number) => {
    const target = now + ms;
    for (;;) {
      let picked: { id: number; t: { fn: () => void; at: number; every: number | null } } | undefined;
      for (const [id, t] of timers) {
        if (t.at <= target && (!picked || t.at < picked.t.at || (t.at === picked.t.at && id < picked.id))) picked = { id, t };
      }
      if (!picked) break;
      const { id, t } = picked;
      now = t.at;
      if (t.every !== null) t.at += t.every; else timers.delete(id);
      t.fn();
    }
    now = target;
  };
  const messages: unknown[] = [];
  let scrolls = 0;
  let probes = 0;
  const listeners = new Map<string, Set<() => void>>();
  const window: any = {
    innerWidth: 390, innerHeight: 800, __mylikeLastListAt: 0,
    CSS: { supports: () => true },
    scrollTo() { scrolls += 1; },
    ReactNativeWebView: { postMessage(raw: string) { messages.push(JSON.parse(raw)); } },
    getComputedStyle: () => ({ overflowY: 'auto' }),
    addEventListener(type: string, fn: () => void) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: () => void) { listeners.get(type)?.delete(fn); },
    __mylikeProbe() { probes += 1; },
  };
  const observers: Array<{ cb: (records: any[]) => void; disconnected: boolean; observed: boolean }> = [];
  class MockMutationObserver {
    constructor(cb: (records: any[]) => void) {
      this.cb = cb;
      this.disconnected = false;
      this.observed = false;
      observers.push(this as any);
    }
    cb: (records: any[]) => void;
    disconnected: boolean;
    observed: boolean;
    observe() { this.observed = true; }
    disconnect() { this.disconnected = true; }
  }
  window.MutationObserver = MockMutationObserver;
  const body = { nodeType: 1, childElementCount: 0, matches: () => false, querySelectorAll: () => [] };
  const document = {
    body, title: '测试', readyState: 'complete',
    scrollingElement: { clientHeight: 700, scrollHeight: 700 },
    elementsFromPoint: () => [], querySelectorAll: () => [],
  };
  const location = { href: 'https://www.douyin.com/user/self?showTab=like', origin: 'https://www.douyin.com' };
  const context = createContext({
    window, document, location,
    Date: { now: () => now },
    setTimeout: (fn: () => void, ms?: number) => schedule(fn, ms ?? 0, null),
    clearTimeout: cancel,
    setInterval: (fn: () => void, ms?: number) => schedule(fn, ms ?? 0, Math.max(1, ms ?? 0)),
    clearInterval: cancel,
    MutationObserver: MockMutationObserver,
    CSS: window.CSS,
  });
  const bootstrap = scrollLoopScript({ opKind: 'likes', max, initialPaused: false });
  runInContext(`function __scrollInit(){
    function logCap(msg){ try{window.ReactNativeWebView.postMessage(JSON.stringify({__mylikeLog:true,op:'likes',msg:String(msg||'')}));}catch(e){} }
    window.__mylikePauseScroll=function(){if(window.__mylikeScrollCtrl)window.__mylikeScrollCtrl.paused=true;};
    window.__mylikeResumeScroll=function(){if(window.__mylikeScrollCtrl)window.__mylikeScrollCtrl.paused=false;};
    ${listLayoutScript}
    ${bootstrap}
  }`, context);
  return {
    window, observers, timers, messages, listeners, advance,
    scrolls: () => scrolls, probes: () => probes,
    init: () => runInContext('__scrollInit()', context),
  };
}

test('repeated scroll bootstrap keeps one loop and one observer, honors pause/resume and cleans up stale runs', () => {
  const h = scrollHarness();
  h.init(); h.init(); h.init();
  assert.equal(h.observers.length, 3);
  assert.equal(h.observers.filter(o => o.observed && !o.disconnected).length, 1);
  assert.equal([...h.timers.values()].filter(t => t.every !== null).length, 1);
  assert.equal(h.scrolls(), 3);
  h.advance(1000);
  assert.equal(h.scrolls(), 4);
  h.advance(3000);
  assert.equal(h.scrolls(), 7);

  const beforePause = h.scrolls();
  h.window.__mylikePauseScroll();
  h.advance(3000);
  assert.equal(h.scrolls(), beforePause);
  h.window.__mylikeResumeScroll();
  h.advance(2000);
  assert.equal(h.scrolls(), beforePause + 2);

  const activeObserver = h.observers.find(o => !o.disconnected)!;
  const mediaSet = h.window.__mylikeMediaSet as Set<unknown>;
  const mediaNode = { nodeType: 1, tagName: 'IMG', matches: () => true, hasAttribute: () => true, childElementCount: 0 };
  activeObserver.cb([{ type: 'childList', addedNodes: [mediaNode] }]);
  assert.equal(mediaSet.size, 1);

  const staleTick = [...h.timers.values()].find(t => t.every !== null)!.fn;
  assert.equal([...(h.listeners.get('pagehide') ?? [])].length, 1);
  assert.equal([...(h.listeners.get('beforeunload') ?? [])].length, 1);
  [...(h.listeners.get('pagehide') ?? [])][0]();
  assert.equal(h.observers.filter(o => o.observed && !o.disconnected).length, 0);
  assert.equal(mediaSet.size, 0);
  assert.equal(h.timers.size, 0);
  assert.equal([...(h.listeners.get('pagehide') ?? [])].length, 0);
  assert.equal([...(h.listeners.get('beforeunload') ?? [])].length, 0);

  const afterCleanup = h.scrolls();
  const messagesAfterCleanup = h.messages.length;
  staleTick();
  h.advance(5000);
  assert.equal(h.scrolls(), afterCleanup);
  assert.equal(h.messages.length, messagesAfterCleanup);
});

test('scroll pushSoon nudges within the minimum gap and ignores pause or stale runs', () => {
  const h = scrollHarness();
  h.init();
  assert.equal(h.scrolls(), 1);
  h.window.__mylikePushSoon();
  h.advance(349);
  assert.equal(h.scrolls(), 1);
  h.advance(1);
  assert.equal(h.scrolls(), 2);

  h.window.__mylikePushSoon();
  h.window.__mylikePushSoon();
  h.advance(349);
  assert.equal(h.scrolls(), 2);
  h.advance(1);
  assert.equal(h.scrolls(), 3);

  h.window.__mylikePauseScroll();
  h.window.__mylikePushSoon();
  h.advance(2000);
  assert.equal(h.scrolls(), 3);

  h.window.__mylikeResumeScroll();
  h.window.__mylikePushSoon();
  h.advance(0);
  assert.equal(h.scrolls(), 4);

  const stalePush = h.window.__mylikePushSoon as () => void;
  h.window.__mylikeCleanupScroll();
  stalePush();
  h.advance(2000);
  assert.equal(h.scrolls(), 4);
  assert.ok(h.probes() >= 1);
});

test('slow initial rendering does not consume the top update scroll budget', () => {
  const h = scrollHarness(4);
  h.init();
  h.advance(8000);
  const ended = () => h.messages.some((m: any) => m.__mylikeScrollEnd);
  assert.equal(ended(), false);
  h.window.__mylikeLastListAt = 8000;
  h.advance(4000);
  assert.equal(ended(), false);
  h.advance(1000);
  assert.equal(ended(), true);
});
