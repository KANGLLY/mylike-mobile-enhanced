import test from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { createCommentCacheStore, mergeUniqueComments, type SheetCache } from '../src/comment-cache.ts';
import type { FullComment } from '../src/douyin-bridge.ts';

function fakeComment(id: string, text = id): FullComment {
  return {
    id,
    text,
    nickname: '用户',
    avatar: null,
    createdAt: null,
    likes: 0,
    replyCount: 0,
    region: null,
    images: [],
    sticker: null,
    liked: false,
  };
}

function fakeEntry(workId: string): SheetCache {
  return {
    workId,
    loaded: true,
    fullComments: [fakeComment(`c_${workId}`)],
    fullCursor: '20',
    fullHasMore: false,
    repliesOpen: {},
    replyState: {},
  };
}

test('createCommentCacheStore evicts least recently used entries and promotes hits', () => {
  const store = createCommentCacheStore(2);
  store.set(fakeEntry('w1'));
  store.set(fakeEntry('w2'));
  equal(store.size(), 2);

  // Touch w1 so w2 becomes least recently used.
  equal(store.get('w1')?.workId, 'w1');
  store.set(fakeEntry('w3'));

  equal(store.has('w1'), true);
  equal(store.has('w2'), false);
  equal(store.has('w3'), true);

  store.clear();
  equal(store.size(), 0);
});

test('mergeUniqueComments deduplicates while preserving order on append and replace', () => {
  const existing = [fakeComment('1', 'first'), fakeComment('2', 'second')];
  const incoming = [fakeComment('2', 'dup'), fakeComment('3', 'third')];

  const appended = mergeUniqueComments(existing, incoming, true);
  deepEqual(appended.map(c => c.id), ['1', '2', '3']);
  equal(appended[1]?.text, 'second');

  const replaced = mergeUniqueComments(existing, incoming, false);
  deepEqual(replaced.map(c => c.id), ['2', '3']);
});
