import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState, createContext } from 'react';
import Ionicons from '@expo/vector-icons/Ionicons';
import { ActivityIndicator, Alert, Image, LayoutAnimation, Modal, Platform, Pressable, StyleSheet, Text, UIManager, View } from 'react-native';
import { GestureDetector, GestureStateManager, useNativeGesture, usePanGesture, useSimultaneousGestures } from 'react-native-gesture-handler';
import Animated, { cancelAnimation, Easing, useAnimatedScrollHandler, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { mediaHeaders } from './douyin';
import { loadEmojiMap } from './douyin-emoji';
import { parseCommentList, type FullComment } from './douyin-bridge';
import { createCommentCacheStore, mergeUniqueComments, type ReplyState, type SheetCache } from './comment-cache';
import { cachedGuestComments, fetchGuestCommentPreview, type GuestComment, type GuestCommentPreview } from './guest-comments';
import { useDouyinSession } from './mobile/douyin-session';
import { saveImageUrl } from './mobile/save-media';
import { useMobile } from './mobile/context';

if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

const REPLY_LAYOUT_ANIMATION = {
  duration: 200,
  update: { type: LayoutAnimation.Types.easeInEaseOut },
  create: { type: LayoutAnimation.Types.easeInEaseOut, property: LayoutAnimation.Properties.opacity },
  delete: { type: LayoutAnimation.Types.easeInEaseOut, property: LayoutAnimation.Properties.opacity },
};

function animateRepliesLayout() {
  try { LayoutAnimation.configureNext(REPLY_LAYOUT_ANIMATION); } catch { /* layout animation is best-effort */ }
}

// Lightweight Douyin-style ring spinner running entirely on the UI thread, so
// reply fetches show immediate feedback without JS re-renders per frame.
function ReplySpinner({ color, trackColor, size = 13 }: { color: string; trackColor: string; size?: number }) {
  const rotation = useSharedValue(0);
  useEffect(() => {
    rotation.value = withRepeat(withTiming(360, { duration: 720, easing: Easing.linear }), -1, false);
    return () => cancelAnimation(rotation);
  }, [rotation]);
  const spinnerStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${rotation.value}deg` }] }));
  return <Animated.View style={[{ width: size, height: size, borderRadius: size / 2, borderWidth: 1.6, borderColor: trackColor, borderTopColor: color, borderRightColor: color }, spinnerStyle]} />;
}

function formatLikes(value: number): string {
  return value >= 10000 ? `${(value / 10000).toFixed(1)}万` : String(value);
}

const EMOJI_SPLIT = /(\[[^\]\n]{1,8}\])/g;
// Renders comment text, swapping Douyin's inline "[微笑]" tokens for the real
// emoji images once the catalogue has loaded; falls back to plain text offline.
function RichText({ text, style, numberOfLines, selectable }: { text: string; style: object; numberOfLines?: number; selectable?: boolean }) {
  const [map, setMap] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    void loadEmojiMap().then(value => { if (alive) setMap(value); });
    return () => { alive = false; };
  }, []);
  if (!Object.keys(map).length) {
    return <Text selectable={selectable} numberOfLines={numberOfLines} style={style}>{text}</Text>;
  }
  return <Text selectable={selectable} numberOfLines={numberOfLines} style={style}>
    {text.split(EMOJI_SPLIT).map((part, index) => {
      const uri = map[part];
      if (uri) return <Image key={index} source={{ uri, headers: mediaHeaders }} style={{ width: 18, height: 18 }} />;
      return part ? <Text key={index}>{part}</Text> : null;
    })}
  </Text>;
}

// Two palettes for the comment sheet. The dark one is the original Douyin-like
// look; the light one is a daytime variant the user can pick in Settings.
const darkColors = {
  sheetBg: '#18181b', border: '#2a2a2f', grip: '#484850',
  title: '#f2f2f5', closeText: '#9a9aa0',
  noticeBg: '#23201b', noticeText: '#b99a5a',
  debugBg: '#202024', debugText: '#7a7a82',
  loginCta: '#ff4d5e',
  replyEmpty: '#7a7a82', footerAction: '#9a9a9a', avatarBg: '#2c2c32',
  name: '#8b8b93', text: '#e9e9ec', meta: '#7a7a82', metaDot: '#5a5a62',
  reply: '#9a9a9a', likeCount: '#8b8b93', likes: '#9a9a9a',
  attachBg: '#2c2c32', footer: '#6f6f78', retry: '#ff4d5e',
  icon: '#9a9a9a', iconFaint: '#55555c', spinner: '#888888',
};
const lightColors = {
  sheetBg: '#ffffff', border: '#e6e6ea', grip: '#cfcfd4',
  title: '#17171a', closeText: '#8a8a90',
  noticeBg: '#fff6e6', noticeText: '#8a6a2f',
  debugBg: '#f2f2f5', debugText: '#8a8a90',
  loginCta: '#e5344f',
  replyEmpty: '#8a8a90', footerAction: '#6a6a72', avatarBg: '#e8e8ee',
  name: '#5a5a62', text: '#1a1a1c', meta: '#8a8a90', metaDot: '#b5b5bc',
  reply: '#7a7a82', likeCount: '#5a5a62', likes: '#8a8a90',
  attachBg: '#e8e8ee', footer: '#9a9aa0', retry: '#e5344f',
  icon: '#8a8a90', iconFaint: '#c2c2c8', spinner: '#999999',
};

function makeStyles(c: typeof darkColors) {
  return StyleSheet.create({
    sheet: { position: 'absolute', bottom: 0, left: 0, right: 0, backgroundColor: c.sheetBg, borderTopLeftRadius: 16, borderTopRightRadius: 16, overflow: 'hidden', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border },
    header: { height: 56, alignItems: 'center', justifyContent: 'center' }, grip: { width: 32, height: 3, borderRadius: 2, backgroundColor: c.grip, position: 'absolute', top: 8 },
    title: { color: c.title, fontWeight: '600', fontSize: 14 }, close: { position: 'absolute', right: 20, top: 14 }, closeText: { color: c.closeText, fontSize: 25 },
    notice: { backgroundColor: c.noticeBg, paddingHorizontal: 14, paddingVertical: 9, flexDirection: 'row', alignItems: 'center', gap: 10 }, noticeText: { color: c.noticeText, fontSize: 11, flex: 1 },
    debug: { color: c.debugText, fontSize: 10, paddingHorizontal: 14, paddingBottom: 6, backgroundColor: c.debugBg },
    loginCta: { color: c.loginCta, fontSize: 12, fontWeight: '600' },
    list: { padding: 14 }, loading: { padding: 28 }, error: { padding: 16, gap: 9, alignItems: 'center' }, more: { padding: 14, alignItems: 'center' },
    replyError: { paddingVertical: 8, paddingLeft: 76, gap: 4, alignItems: 'flex-start' }, replyEmpty: { color: c.replyEmpty, fontSize: 12, paddingVertical: 8, paddingLeft: 76 },
    replyFooter: { flexDirection: 'row', alignItems: 'center', gap: 24, paddingLeft: 76, paddingVertical: 10, marginBottom: 4 },
    footerActionRow: { flexDirection: 'row', alignItems: 'center', gap: 2 }, footerAction: { color: c.footerAction, fontSize: 13 },
    row: { flexDirection: 'row', gap: 10, marginBottom: 24, alignItems: 'flex-start' }, replyRow: { marginBottom: 12, paddingLeft: 46 },
    avatar: { width: 36, height: 36, borderRadius: 18, backgroundColor: c.avatarBg }, replyAvatar: { width: 26, height: 26, borderRadius: 13 },
    body: { flex: 1, gap: 5 },
    name: { color: c.name, fontSize: 12.5 }, replyName: { fontSize: 11.5 },
    text: { color: c.text, fontSize: 15, lineHeight: 22 }, replyText: { fontSize: 14, lineHeight: 20 },
    metaRow: { flexDirection: 'row', alignItems: 'center', gap: 8 }, meta: { color: c.meta, fontSize: 11 }, metaDot: { color: c.metaDot, fontSize: 11 },
    reply: { color: c.reply, fontSize: 12 }, expandReplies: { flexDirection: 'row', alignItems: 'center', gap: 3, marginTop: 1 },
    actions: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingTop: 2 }, likeCol: { alignItems: 'center', minWidth: 26 }, likeCount: { color: c.likeCount, fontSize: 10.5, marginTop: 1 }, dislike: {},
    likes: { color: c.likes, fontSize: 11, paddingTop: 2, maxWidth: 58 },
    attachments: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 }, attachment: { width: 84, height: 84, borderRadius: 6, backgroundColor: c.attachBg },
    previewRoot: { flex: 1, backgroundColor: '#000', justifyContent: 'center' },
    previewImage: { width: '100%', height: '72%' },
    previewBar: { position: 'absolute', left: 0, right: 0, bottom: 0, flexDirection: 'row', justifyContent: 'space-around', paddingTop: 14, backgroundColor: '#000000aa' },
    previewBtn: { paddingVertical: 10, paddingHorizontal: 18 },
    previewBtnText: { color: '#ffffff', fontSize: 15 },
    previewSaveText: { color: '#3ddc84', fontSize: 15, fontWeight: '600' },
    footer: { color: c.footer, textAlign: 'center', fontSize: 12, padding: 12 }, retry: { color: c.retry, fontSize: 12 },
  });
}

type CommentThemeValue = { light: boolean; C: typeof darkColors; styles: ReturnType<typeof makeStyles> };
const darkTheme: CommentThemeValue = { light: false, C: darkColors, styles: makeStyles(darkColors) };
const lightTheme: CommentThemeValue = { light: true, C: lightColors, styles: makeStyles(lightColors) };
const ThemeCtx = createContext<CommentThemeValue>(darkTheme);
const useCommentTheme = () => useContext(ThemeCtx);

const GuestCommentRow = memo(function GuestCommentRow({ item }: { item: GuestComment }) {
  const { styles } = useCommentTheme();
  const [failed, setFailed] = useState(false); const [expanded, setExpanded] = useState(false);
  useEffect(() => { setFailed(false); }, [item.avatar]);
  const meta = [item.createdAt ? new Date(item.createdAt).toLocaleDateString() : '', item.region].filter(Boolean).join(' · ');
  return <View style={styles.row}>
    {item.avatar && !failed ? <Image source={{ uri: item.avatar, headers: mediaHeaders }} style={styles.avatar} onError={() => setFailed(true)} /> : <View style={styles.avatar} />}
    <View style={styles.body}><Text style={styles.name}>{item.nickname}</Text><RichText text={item.text} style={styles.text} numberOfLines={expanded ? undefined : 6} selectable />
      {item.text.length > 160 && <Pressable accessibilityRole="button" onPress={() => setExpanded(value => !value)} hitSlop={5}><Text style={styles.reply}>{expanded ? '收起' : '展开'}</Text></Pressable>}
      {!!meta && <Text style={styles.meta}>{meta}</Text>}
      {!!item.replyCount && <Text style={styles.reply}>{item.replyCount} 条回复 · 游客暂不可读取</Text>}
    </View>{item.likes !== null && <Text accessibilityLabel={`${item.likes} 个赞`} style={styles.likes}>♡ {item.likes}</Text>}
  </View>;
});

const FullCommentRow = memo(function FullCommentRow({ item, depth, repliesOpen, onToggleReplies, loadingReplies, initialLoading, onPreview }: {
  item: FullComment; depth: number; repliesOpen?: boolean; onToggleReplies?: () => void; loadingReplies?: boolean; initialLoading?: boolean; onPreview?: (url: string) => void;
}) {
  const { styles, C } = useCommentTheme();
  const [failed, setFailed] = useState(false); const [expanded, setExpanded] = useState(false);
  useEffect(() => { setFailed(false); }, [item.avatar]);
  const meta = [item.createdAt ? new Date(item.createdAt).toLocaleDateString() : '', item.region].filter(Boolean).join(' · ');
  return <View style={[styles.row, depth > 0 && styles.replyRow]}>
    {item.avatar && !failed ? <Image source={{ uri: item.avatar, headers: mediaHeaders }} style={[styles.avatar, depth > 0 && styles.replyAvatar]} onError={() => setFailed(true)} /> : <View style={[styles.avatar, depth > 0 && styles.replyAvatar]} />}
    <View style={styles.body}>
      <Text style={[styles.name, depth > 0 && styles.replyName]}>{item.nickname}</Text>
      <RichText text={item.text} style={[styles.text, depth > 0 && styles.replyText]} numberOfLines={expanded ? undefined : 6} selectable />
      {item.text.length > 160 && <Pressable accessibilityRole="button" onPress={() => setExpanded(value => !value)} hitSlop={5}><Text style={styles.reply}>{expanded ? '收起' : '展开'}</Text></Pressable>}
      {item.attachments.length > 0 && <View style={styles.attachments}>{item.attachments.map(attachment => <Pressable key={attachment.url} accessibilityRole="imagebutton" accessibilityLabel="放大查看图片评论或表情包" onPress={() => onPreview?.(attachment.url)}><Image source={{ uri: attachment.url, headers: mediaHeaders }} style={styles.attachment} resizeMode="cover" /></Pressable>)}</View>}
      <View style={styles.metaRow}>
        {!!meta && <Text style={styles.meta}>{meta}</Text>}
        {depth === 0 && <Text style={styles.metaDot}>·</Text>}
        {depth === 0 && <Text style={styles.reply}>回复</Text>}
      </View>
      {item.replyCount > 0 && depth === 0 && onToggleReplies && (initialLoading || !repliesOpen) && (initialLoading
        ? <View style={[styles.expandReplies, { gap: 6 }]}><ReplySpinner color={C.footerAction} trackColor={C.iconFaint} /><Text style={styles.reply}>加载中…</Text></View>
        : <Pressable accessibilityRole="button" onPress={onToggleReplies} hitSlop={5} style={styles.expandReplies}><Text style={styles.reply}>{loadingReplies ? '正在读取回复…' : `展开 ${item.replyCount} 条回复`}</Text><Ionicons name="chevron-down" size={13} color={C.icon} /></Pressable>)}
    </View>
    <View style={styles.actions}>
      <View style={styles.likeCol}>
        <Ionicons name="heart-outline" size={16} color={C.icon} />
        {item.likes !== null && <Text style={styles.likeCount}>{formatLikes(item.likes)}</Text>}
      </View>
      <Ionicons name="heart-dislike-outline" size={16} color={C.iconFaint} style={styles.dislike} />
    </View>
  </View>;
});

// One row in the flat list. Replies are flattened to depth 1, followed by an
// optional "load more replies" row or an inline reply error row.
type ListRow =
  | { key: string; type: 'comment'; item: FullComment }
  | { key: string; type: 'reply'; item: FullComment }
  | { key: string; type: 'replyFooter'; comment: FullComment; hasMore: boolean; loading: boolean }
  | { key: string; type: 'replyEmpty'; comment: FullComment }
  | { key: string; type: 'replyError'; comment: FullComment; error: string };

// Keep up to 12 recently viewed or preloaded works so switching/reopening
// renders immediately while bounding memory usage.
const commentCache = createCommentCacheStore(12);
const inFlightFull = new Map<string, Promise<SheetCache>>();
const inFlightGuest = new Map<string, Promise<void>>();
export type CommentRequester = (operation: 'comments', params: Record<string, string>, timeoutMs?: number) => Promise<{ status: number; body: string }>;

function fetchInitialFullComments(workId: string, request: CommentRequester): Promise<SheetCache> {
  const existing = inFlightFull.get(workId);
  if (existing) return existing;
  const task = (async () => {
    const response = await request('comments', {
      aweme_id: workId, cursor: '0', count: '20', item_type: '0',
      insert_ids: '', whale_cut_token: '', cut_version: '1', rcFT: '',
    });
    const page = parseCommentList(response.body, workId, '0', response.status);
    const entry: SheetCache = {
      workId,
      loaded: true,
      fullComments: mergeUniqueComments([], page.items, false),
      fullCursor: page.nextCursor,
      fullHasMore: page.hasMore,
      repliesOpen: {},
      replyState: {},
    };
    commentCache.set(entry);
    return entry;
  })();
  inFlightFull.set(workId, task);
  void task.finally(() => {
    if (inFlightFull.get(workId) === task) inFlightFull.delete(workId);
  });
  return task;
}

/**
 * Background-preload comments for a feed item so opening its comment sheet
 * displays cached results without waiting. Transient errors stay silent.
 */
export async function prefetchWorkComments(
  workId: string,
  session: { loggedIn: boolean; request: CommentRequester },
): Promise<void> {
  if (!workId) return;
  if (session.loggedIn) {
    if (commentCache.get(workId)?.loaded) return;
    await fetchInitialFullComments(workId, session.request).catch(() => {});
    return;
  }
  if (cachedGuestComments(workId)) return;
  if (inFlightGuest.has(workId)) {
    await inFlightGuest.get(workId);
    return;
  }
  const guestTask = fetchGuestCommentPreview(workId).then(() => {}).catch(() => {});
  inFlightGuest.set(workId, guestTask);
  try {
    await guestTask;
  } finally {
    if (inFlightGuest.get(workId) === guestTask) inFlightGuest.delete(workId);
  }
}

// Remember each video's comment scroll offset so closing and reopening the sheet
// returns to where the user was, instead of jumping back to the first comment.
const scrollPositions: Record<string, number> = {};

type WorkCommentsController = ReturnType<typeof useWorkComments>;

function useWorkComments(workId: string) {
  const { request, loggedIn, openLogin, checkLogin, loginDebug } = useDouyinSession();
  const [result, setResult] = useState<GuestCommentPreview | null>(() => cachedGuestComments(workId));
  const [error, setError] = useState(''); const [refreshing, setRefreshing] = useState(false); const [attempt, setAttempt] = useState(0);
  const seed = commentCache.get(workId);
  const [fullComments, setFullComments] = useState<FullComment[]>(seed?.fullComments ?? []); const [fullCursor, setFullCursor] = useState<string | null>(seed?.fullCursor ?? null);
  const [fullHasMore, setFullHasMore] = useState<boolean>(seed?.fullHasMore ?? false); const [fullLoading, setFullLoading] = useState(false); const [fullLoadingMore, setFullLoadingMore] = useState(false); const [fullError, setFullError] = useState('');
  const [preview, setPreview] = useState<string | null>(null); const [savingPreview, setSavingPreview] = useState(false);
  const [repliesOpen, setRepliesOpen] = useState<Record<string, boolean>>(seed?.repliesOpen ?? {});
  const [replyState, setReplyState] = useState<Record<string, ReplyState>>(seed?.replyState ?? {});
  const freshRepliesRef = useRef<Map<string, number>>(new Map());
  const replyStateRef = useRef(replyState);
  replyStateRef.current = replyState;
  const clearFreshReply = useCallback((key: string) => { freshRepliesRef.current.delete(key); }, []);
  const loadedRef = useRef(Boolean(seed?.loaded));
  const ownerWorkRef = useRef(workId);
  const aliveRef = useRef(true);
  useEffect(() => () => { aliveRef.current = false; }, []);
  const current = result?.workId === workId ? result : null;

  const initedRef = useRef(false);
  useEffect(() => {
    if (initedRef.current) return;
    initedRef.current = true;
    if (!loggedIn) void checkLogin(true);
  }, [checkLogin, loggedIn]);

  const loadFull = useCallback(async (cursor: string, append: boolean) => {
    if (append) setFullLoadingMore(true); else setFullLoading(true);
    setFullError('');
    try {
      if (!append && cursor === '0') {
        const entry = await fetchInitialFullComments(workId, request);
        if (!aliveRef.current || ownerWorkRef.current !== workId) return;
        loadedRef.current = true;
        setFullComments(entry.fullComments);
        setFullCursor(entry.fullCursor);
        setFullHasMore(entry.fullHasMore);
        return;
      }
      const response = await request('comments', {
        aweme_id: workId, cursor, count: '20', item_type: '0',
        insert_ids: '', whale_cut_token: '', cut_version: '1', rcFT: '',
      });
      const page = parseCommentList(response.body, workId, cursor, response.status);
      if (!aliveRef.current || ownerWorkRef.current !== workId) return;
      loadedRef.current = true;
      setFullComments(previous => mergeUniqueComments(previous, page.items, append));
      setFullCursor(page.nextCursor);
      setFullHasMore(page.hasMore);
    } catch (failure) {
      if (aliveRef.current && ownerWorkRef.current === workId) {
        setFullError(failure instanceof Error ? failure.message : '读取评论失败，请重试。');
      }
    } finally {
      if (aliveRef.current) {
        if (append) setFullLoadingMore(false); else setFullLoading(false);
      }
    }
  }, [request, workId]);

  const loadReplies = useCallback(async (comment: FullComment, cursor: string, append: boolean, limit: number) => {
    setReplyState(previous => {
      const base = previous[comment.id] ?? { items: [], cursor: null, hasMore: false, loaded: false, loading: false, error: '' } as ReplyState;
      return { ...previous, [comment.id]: { ...base, loading: true, error: '' } };
    });
    try {
      const response = await request('commentReplies', {
        item_id: workId, comment_id: comment.id, cursor, count: String(limit), item_type: '0',
      }, 8000);
      const page = parseCommentList(response.body, workId, cursor, response.status);
      const existingItems = replyStateRef.current[comment.id]?.items ?? [];
      const existingIds = new Set(existingItems.map(item => item.id));
      const freshReplies = page.items.filter(item => !existingIds.has(item.id));
      freshReplies.forEach((item, index) => { freshRepliesRef.current.set(`${comment.id}_${item.id}`, index); });
      animateRepliesLayout();
      setReplyState(previous => {
        const base = previous[comment.id] ?? { items: [], cursor: null, hasMore: false, loaded: false, loading: false, error: '' } as ReplyState;
        const merged = mergeUniqueComments(base.items, page.items, append);
        return { ...previous, [comment.id]: { items: merged, cursor: page.nextCursor, hasMore: page.hasMore, loaded: true, loading: false, error: '' } };
      });
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : '回复读取失败，请重试。';
      animateRepliesLayout();
      setReplyState(previous => {
        const base = previous[comment.id] ?? { items: [], cursor: null, hasMore: false, loaded: false, loading: false, error: '' } as ReplyState;
        return { ...previous, [comment.id]: { ...base, loading: false, error: message } };
      });
    }
  }, [request, workId]);

  const toggleReplies = useCallback((comment: FullComment) => {
    if (repliesOpen[comment.id]) {
      animateRepliesLayout();
      setRepliesOpen(previous => ({ ...previous, [comment.id]: false }));
      return;
    }
    const state = replyState[comment.id];
    const initialLoad = !state || (!state.loaded && !state.loading);
    // Initial loads swap the expand button for an in-place spinner on the same
    // line, so skip the layout animation there; existing replies still animate.
    if (!initialLoad) animateRepliesLayout();
    setRepliesOpen(previous => ({ ...previous, [comment.id]: true }));
    if (initialLoad) void loadReplies(comment, '0', false, 3);
  }, [repliesOpen, replyState, loadReplies]);

  const rows = useMemo<ListRow[]>(() => {
    const out: ListRow[] = [];
    for (const comment of fullComments) {
      out.push({ key: comment.id, type: 'comment', item: comment });
      if (!repliesOpen[comment.id]) continue;
      const state = replyState[comment.id];
      if (state?.items.length) for (const reply of state.items) out.push({ key: `${comment.id}_${reply.id}`, type: 'reply', item: reply });
      // While the first batch (or a retry) is loading with no replies on screen,
      // keep the footer/error rows hidden: the in-place spinner replaces them.
      if (state?.loading && !state?.items.length) continue;
      if (state?.error) out.push({ key: `${comment.id}_err`, type: 'replyError', comment, error: state.error });
      else if (state?.loaded && state.items.length === 0 && !state.hasMore) out.push({ key: `${comment.id}_empty`, type: 'replyEmpty', comment });
      out.push({ key: `${comment.id}_footer`, type: 'replyFooter', comment, hasMore: !!state?.hasMore && !!state?.cursor, loading: !!state?.loading });
    }
    return out;
  }, [fullComments, repliesOpen, replyState]);

  useEffect(() => {
    ownerWorkRef.current = workId;
    freshRepliesRef.current.clear();
    if (!loggedIn) {
      loadedRef.current = false;
      return;
    }
    const cached = commentCache.get(workId);
    if (cached?.loaded) {
      loadedRef.current = true;
      setFullComments(cached.fullComments);
      setFullCursor(cached.fullCursor);
      setFullHasMore(cached.fullHasMore);
      setRepliesOpen(cached.repliesOpen);
      setReplyState(cached.replyState);
      return;
    }
    loadedRef.current = false;
    setFullComments([]); setFullCursor(null); setFullHasMore(false); setRepliesOpen({}); setReplyState({});
    void loadFull('0', false);
  }, [loggedIn, workId, loadFull]);

  useEffect(() => {
    if (loggedIn) return;
    let alive = true; const abort = new AbortController();
    setError(''); const cached = cachedGuestComments(workId); setResult(cached); setRefreshing(true);
    void fetchGuestCommentPreview(workId, abort.signal, attempt > 0).then(page => { if (alive) setResult(page); })
      .catch(failure => { if (alive) setError(failure instanceof Error ? failure.message : '读取失败。'); }).finally(() => { if (alive) setRefreshing(false); });
    return () => { alive = false; abort.abort(); };
  }, [workId, attempt, loggedIn]);

  useEffect(() => {
    if (ownerWorkRef.current !== workId) return;
    if (!loadedRef.current && fullComments.length === 0) return;
    commentCache.set({ workId, loaded: loadedRef.current, fullComments, fullCursor, fullHasMore, repliesOpen, replyState });
  }, [workId, fullComments, fullCursor, fullHasMore, repliesOpen, replyState]);

  const retry = useCallback(() => { if (!refreshing) setAttempt(value => value + 1); }, [refreshing]);
  const retryFull = useCallback(() => { if (!fullLoading) void loadFull(fullComments.length ? (fullCursor ?? '0') : '0', false); }, [fullLoading, loadFull, fullComments.length, fullCursor]);
  const savePreview = useCallback(async () => {
    if (!preview || savingPreview) return;
    setSavingPreview(true);
    try { await saveImageUrl(preview); Alert.alert('已保存', '表情包已保存到手机相册。'); }
    catch (failure) { Alert.alert('保存失败', failure instanceof Error ? failure.message : '请稍后重试。'); }
    finally { setSavingPreview(false); }
  }, [preview, savingPreview]);

  return {
    loggedIn, openLogin, loginDebug, current, error, refreshing,
    fullComments, fullCursor, fullHasMore, fullLoading, fullLoadingMore, fullError,
    rows, repliesOpen, replyState, preview, setPreview, savingPreview, savePreview,
    freshRepliesRef, clearFreshReply,
    loadFull, loadReplies, toggleReplies, setRepliesOpen, retry, retryFull,
  };
}

function CommentStatusBanner({ ctrl }: { ctrl: WorkCommentsController }) {
  const { styles } = useCommentTheme();
  if (ctrl.loggedIn) return null;
  return <>
    <View style={styles.notice}><Text style={styles.noticeText}>游客有限预览 · 登录后可看完整评论和回复</Text><Pressable accessibilityRole="button" accessibilityLabel="登录抖音" onPress={ctrl.openLogin} hitSlop={8}><Text style={styles.loginCta}>登录</Text></Pressable><Pressable accessibilityRole="button" accessibilityLabel="刷新评论预览" disabled={ctrl.refreshing} onPress={ctrl.retry} hitSlop={8}><Text style={styles.retry}>{ctrl.refreshing ? '读取中' : '刷新'}</Text></Pressable></View>
    {ctrl.loginDebug ? <Text style={styles.debug}>{ctrl.loginDebug}</Text> : null}
  </>;
}

function AnimatedReplyRow({ item, rowKey, freshIndex, onPreview, clearFreshReply }: {
  item: FullComment; rowKey: string; freshIndex?: number; onPreview?: (url: string) => void; clearFreshReply: (key: string) => void;
}) {
  const isFresh = freshIndex !== undefined;
  const opacity = useSharedValue(isFresh ? 0 : 1);
  const translateY = useSharedValue(isFresh ? -6 : 0);
  useEffect(() => {
    if (!isFresh) return;
    const delay = Math.min(Math.max(0, freshIndex ?? 0), 5) * 20;
    opacity.value = withDelay(delay, withTiming(1, { duration: 190, easing: Easing.out(Easing.cubic) }));
    translateY.value = withDelay(delay, withTiming(0, { duration: 190, easing: Easing.out(Easing.cubic) }));
    const timer = setTimeout(() => clearFreshReply(rowKey), delay + 190);
    return () => { clearTimeout(timer); clearFreshReply(rowKey); };
  }, [rowKey, isFresh, freshIndex, clearFreshReply, opacity, translateY]);
  const style = useAnimatedStyle(() => ({ opacity: opacity.value, transform: [{ translateY: translateY.value }] }));
  return <Animated.View style={style}><FullCommentRow item={item} depth={1} onPreview={onPreview} /></Animated.View>;
}

function FullRowView({ row, ctrl }: { row: ListRow; ctrl: WorkCommentsController }) {
  const { styles, C } = useCommentTheme();
  if (row.type === 'comment') {
    const state = ctrl.replyState[row.item.id];
    return <FullCommentRow item={row.item} depth={0} repliesOpen={!!ctrl.repliesOpen[row.item.id]} loadingReplies={!!state?.loading} initialLoading={!!ctrl.repliesOpen[row.item.id] && !!state?.loading && !state?.items.length} onToggleReplies={row.item.replyCount > 0 ? () => ctrl.toggleReplies(row.item) : undefined} onPreview={ctrl.setPreview} />;
  }
  if (row.type === 'reply') return <AnimatedReplyRow item={row.item} rowKey={row.key} freshIndex={ctrl.freshRepliesRef.current.get(row.key)} onPreview={ctrl.setPreview} clearFreshReply={ctrl.clearFreshReply} />;
  if (row.type === 'replyFooter') return <View style={styles.replyFooter}>
    {row.hasMore ? <Pressable accessibilityRole="button" disabled={row.loading} onPress={() => void ctrl.loadReplies(row.comment, ctrl.replyState[row.comment.id]?.cursor ?? '0', true, 10)} hitSlop={6} style={[styles.footerActionRow, row.loading && { gap: 6 }]}>
      {row.loading
        ? <><ReplySpinner color={C.footerAction} trackColor={C.iconFaint} /><Text style={styles.footerAction}>加载中…</Text></>
        : <><Text style={styles.footerAction}>展开更多</Text><Ionicons name="chevron-down" size={13} color={C.icon} /></>}
    </Pressable> : null}
    <Pressable accessibilityRole="button" onPress={() => { animateRepliesLayout(); ctrl.setRepliesOpen(previous => ({ ...previous, [row.comment.id]: false })); }} hitSlop={6} style={styles.footerActionRow}><Text style={styles.footerAction}>收起</Text><Ionicons name="chevron-up" size={13} color={C.icon} /></Pressable>
  </View>;
  if (row.type === 'replyEmpty') return <Text style={styles.replyEmpty}>暂无回复</Text>;
  return <Pressable accessibilityRole="button" onPress={() => void ctrl.loadReplies(row.comment, '0', false, 3)} style={styles.replyError}><Text style={styles.meta}>回复读取失败：{row.error}</Text><Text style={styles.retry}>点按重试</Text></Pressable>;
}

function AttachmentPreviewModal({ ctrl }: { ctrl: WorkCommentsController }) {
  const insets = useSafeAreaInsets();
  const { styles } = useCommentTheme();
  return <Modal transparent visible={ctrl.preview !== null} animationType="fade" onRequestClose={() => ctrl.setPreview(null)}>
    <View style={styles.previewRoot}>
      <Pressable accessibilityLabel="关闭预览" style={StyleSheet.absoluteFill} onPress={() => ctrl.setPreview(null)} />
      {ctrl.preview ? <Image source={{ uri: ctrl.preview, headers: mediaHeaders }} style={styles.previewImage} resizeMode="contain" /> : null}
      <View style={[styles.previewBar, { paddingBottom: Math.max(16, insets.bottom) }]}>
        <Pressable accessibilityRole="button" onPress={() => ctrl.setPreview(null)} style={styles.previewBtn}><Text style={styles.previewBtnText}>关闭</Text></Pressable>
        <Pressable accessibilityRole="button" disabled={ctrl.savingPreview} onPress={() => void ctrl.savePreview()} style={styles.previewBtn}><Text style={styles.previewSaveText}>{ctrl.savingPreview ? '保存中…' : '保存到相册'}</Text></Pressable>
      </View>
    </View>
  </Modal>;
}

export function InlineWorkComments({ workId, countHint }: { workId: string; countHint?: number }) {
  const { preferences } = useMobile();
  const theme = preferences.commentTheme === 'light' ? lightTheme : darkTheme;
  const { styles, C } = theme;
  const ctrl = useWorkComments(workId);
  const headingCount = ctrl.loggedIn
    ? (ctrl.fullComments.length || countHint)
    : (countHint ?? ctrl.current?.items.length);

  return <ThemeCtx.Provider value={theme}><View style={{ paddingTop: 14 }}>
    <View style={{ paddingHorizontal: 18, paddingBottom: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
      <Text style={styles.title}>{headingCount !== undefined ? `评论 · ${headingCount} 条` : '评论'}</Text>
    </View>
    <CommentStatusBanner ctrl={ctrl} />
    {ctrl.loggedIn ? <View style={styles.list}>
      {ctrl.fullLoading && !ctrl.fullComments.length && <ActivityIndicator color={C.spinner} style={styles.loading} />}
      {!!ctrl.fullError && <Pressable onPress={ctrl.retryFull} style={styles.error}><Text style={styles.meta}>{ctrl.fullError}</Text><Text style={styles.retry}>点按重试</Text></Pressable>}
      {!ctrl.fullLoading && !ctrl.fullError && ctrl.rows.length === 0 && <Text style={styles.meta}>还没有评论。</Text>}
      {ctrl.rows.map(row => <FullRowView key={row.key} row={row} ctrl={ctrl} />)}
      {ctrl.fullHasMore && ctrl.fullCursor ? (
        <Pressable accessibilityRole="button" disabled={ctrl.fullLoadingMore} onPress={() => void ctrl.loadFull(ctrl.fullCursor!, true)} style={styles.more}>
          {ctrl.fullLoadingMore ? <ActivityIndicator color={C.spinner} /> : <Text style={styles.reply}>加载更多评论</Text>}
        </Pressable>
      ) : (ctrl.rows.length > 0 ? <Text style={styles.footer}>已展示全部评论</Text> : null)}
    </View> : <View style={styles.list}>
      {!ctrl.current && ctrl.refreshing && <ActivityIndicator color={C.spinner} style={styles.loading} />}
      {!!ctrl.error && <Pressable onPress={ctrl.retry} style={styles.error}><Text style={styles.meta}>{ctrl.error}</Text><Text style={styles.retry}>点按重试</Text></Pressable>}
      {ctrl.current && (ctrl.current.items.length > 0
        ? <>
            {ctrl.current.items.map(item => <GuestCommentRow key={item.id} item={item} />)}
            <Text style={styles.footer}>仅展示游客可读取的预览，登录后可看全部评论。</Text>
          </>
        : <Text style={styles.meta}>分享接口未提供预览，无法据此判断作品是否无评论。</Text>)}
    </View>}
    <AttachmentPreviewModal ctrl={ctrl} />
  </View></ThemeCtx.Provider>;
}

export function CommentSheet({ workId, height, onClose, onClosing, closeRequest = 0 }: { workId: string; height: number; onClose: () => void; onClosing?: () => void; closeRequest?: number }) {
  const insets = useSafeAreaInsets();
  const { preferences } = useMobile();
  const theme = preferences.commentTheme === 'light' ? lightTheme : darkTheme;
  const { styles, C } = theme;
  const ctrl = useWorkComments(workId);
  const offset = useSharedValue(height); const closing = useSharedValue(false); const previousClose = useRef(closeRequest);
  const scrollY = useSharedValue(0); const start = useSharedValue({ x: 0, y: 0 }); const [dragging, setDragging] = useState(false);
  const listRef = useRef<any>(null); const scrollRestored = useRef(false); const restoredShared = useSharedValue(false); const scrolledShared = useSharedValue(false);
  const saveScroll = useCallback((id: string, y: number) => { scrollPositions[id] = y; }, []);
  const onContentSize = useCallback(() => {
    if (scrollRestored.current) return;
    scrollRestored.current = true; restoredShared.value = true;
    const y = scrollPositions[workId] ?? 0;
    if (y > 0) listRef.current?.scrollToOffset({ offset: y, animated: false });
  }, [workId, restoredShared]);

  useEffect(() => {
    closing.value = false; offset.value = height; offset.value = withTiming(0, { duration: 250 });
    return () => cancelAnimation(offset);
  }, [workId, height, closing, offset]);
  const close = useCallback(() => {
    if (closing.value) return; closing.value = true; onClosing?.();
    offset.value = withTiming(height, { duration: 250 }, done => { if (done) scheduleOnRN(onClose); });
  }, [height, closing, offset, onClose, onClosing]);
  useEffect(() => { if (previousClose.current !== closeRequest) { previousClose.current = closeRequest; close(); } }, [closeRequest, close]);
  const pan = usePanGesture({ activeOffsetY: [-12, 12], failOffsetX: [-18, 18],
    onUpdate: event => { 'worklet'; if (!closing.value) offset.value = Math.max(0, event.translationY); },
    onDeactivate: event => { 'worklet'; if (!event.canceled && event.translationY > 0 && (event.translationY > 85 || event.velocityY > 900)) scheduleOnRN(close); else if (!closing.value) offset.value = withTiming(0, { duration: 180 }); },
  });
  const listPan = usePanGesture({ manualActivation: true, maxPointers: 1,
    onTouchesDown: event => { 'worklet'; const touch = event.allTouches[0]; if (!touch || event.numberOfTouches !== 1 || scrollY.value > 1 || closing.value) GestureStateManager.fail(event.handlerTag); else start.value = { x: touch.absoluteX, y: touch.absoluteY }; },
    onTouchesMove: event => {
      'worklet'; const touch = event.allTouches[0]; if (!touch || event.numberOfTouches !== 1) { GestureStateManager.fail(event.handlerTag); return; }
      const y = touch.absoluteY - start.value.y; const x = touch.absoluteX - start.value.x;
      if (Math.abs(x) > 18 || y < -8 || scrollY.value > 1 || closing.value) GestureStateManager.fail(event.handlerTag);
      else if (y > 12) GestureStateManager.activate(event.handlerTag);
    },
    onActivate: () => { 'worklet'; scheduleOnRN(setDragging, true); },
    onUpdate: event => { 'worklet'; if (!closing.value) offset.value = Math.max(0, event.translationY); },
    onDeactivate: event => { 'worklet'; if (!event.canceled && event.translationY > 0 && (event.translationY > 85 || event.velocityY > 900)) scheduleOnRN(close); else if (!closing.value) offset.value = withTiming(0, { duration: 180 }); },
    onFinalize: () => { 'worklet'; scheduleOnRN(setDragging, false); },
  });
  const native = useNativeGesture(); const listGesture = useSimultaneousGestures(listPan, native);
  const scroll = useAnimatedScrollHandler({ onScroll: event => { scrollY.value = Math.max(0, event.contentOffset.y); if (event.contentOffset.y > 80) scrolledShared.value = true; if (restoredShared.value) scheduleOnRN(saveScroll, workId, event.contentOffset.y); } });
  const style = useAnimatedStyle(() => ({ transform: [{ translateY: offset.value }] }));

  return <ThemeCtx.Provider value={theme}><>
    <Animated.View accessibilityViewIsModal style={[styles.sheet, { height }, style]}>
    <GestureDetector gesture={pan}><View style={styles.header}><View style={styles.grip} /><Text style={styles.title}>{ctrl.loggedIn ? `评论 · ${ctrl.fullComments.length} 条` : `评论预览${ctrl.current ? ` · ${ctrl.current.items.length} 条` : ''}`}</Text><Pressable accessibilityLabel="关闭评论" onPress={close} hitSlop={15} style={styles.close}><Text style={styles.closeText}>×</Text></Pressable></View></GestureDetector>
    <CommentStatusBanner ctrl={ctrl} />
    {ctrl.loggedIn
      ? <>
        {ctrl.fullLoading && !ctrl.fullComments.length && <ActivityIndicator color={C.spinner} style={styles.loading} />}
        {!!ctrl.fullError && <Pressable onPress={ctrl.retryFull} style={styles.error}><Text style={styles.meta}>{ctrl.fullError}</Text><Text style={styles.retry}>点按重试</Text></Pressable>}
        {!ctrl.fullLoading || ctrl.fullComments.length > 0 ? <GestureDetector gesture={listGesture}><Animated.FlatList ref={listRef} onContentSizeChange={onContentSize} data={ctrl.rows} keyExtractor={row => row.key} contentContainerStyle={[styles.list, { paddingBottom: Math.max(16, insets.bottom) }]} style={{ flex: 1 }}
          initialNumToRender={10} maxToRenderPerBatch={8} windowSize={5} scrollEnabled={!dragging} onScroll={scroll} scrollEventThrottle={16} bounces={false} overScrollMode="never"
          ListEmptyComponent={!ctrl.fullLoading && !ctrl.fullError ? <Text style={styles.meta}>还没有评论。</Text> : undefined}
          onEndReachedThreshold={0.7}
          onEndReached={() => { if (ctrl.fullHasMore && !ctrl.fullLoading && !ctrl.fullLoadingMore && scrolledShared.value && ctrl.fullCursor) void ctrl.loadFull(ctrl.fullCursor, true); }}
          ListFooterComponent={ctrl.fullHasMore
            ? (ctrl.fullLoadingMore ? <ActivityIndicator color={C.spinner} style={styles.more} /> : undefined)
            : ctrl.rows.length ? <Text style={styles.footer}>已展示全部评论</Text> : undefined}
          renderItem={({ item }) => <FullRowView row={item} ctrl={ctrl} />} /></GestureDetector> : null}
      </>
      : <>
        {!ctrl.current && ctrl.refreshing && <ActivityIndicator color={C.spinner} style={styles.loading} />}
        {!!ctrl.error && <Pressable onPress={ctrl.retry} style={styles.error}><Text style={styles.meta}>{ctrl.error}</Text><Text style={styles.retry}>点按重试</Text></Pressable>}
        {ctrl.current && <GestureDetector gesture={listGesture}><Animated.FlatList ref={listRef} onContentSizeChange={onContentSize} data={ctrl.current.items} keyExtractor={item => item.id} contentContainerStyle={[styles.list, { paddingBottom: Math.max(16, insets.bottom) }]} style={{ flex: 1 }}
          initialNumToRender={10} maxToRenderPerBatch={8} windowSize={5} scrollEnabled={!dragging} onScroll={scroll} scrollEventThrottle={16} bounces={false} overScrollMode="never"
          ListEmptyComponent={<Text style={styles.meta}>分享接口未提供预览，无法据此判断作品是否无评论。</Text>}
          ListFooterComponent={ctrl.current.items.length ? <Text style={styles.footer}>仅展示游客可读取的预览，登录后可看全部评论。</Text> : undefined}
          renderItem={({ item }) => <GuestCommentRow item={item} />} /></GestureDetector>}
      </>}
  </Animated.View>
    <AttachmentPreviewModal ctrl={ctrl} />
  </></ThemeCtx.Provider>;
}
