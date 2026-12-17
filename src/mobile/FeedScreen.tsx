import Ionicons from '@expo/vector-icons/Ionicons';
import { useIsFocused } from '@react-navigation/native';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, BackHandler, FlatList, Image, Modal, Pressable, ScrollView, StatusBar, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { GestureDetector, GestureHandlerRootView, useNativeGesture, usePanGesture } from 'react-native-gesture-handler';
import Animated, { cancelAnimation, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import * as ScreenOrientation from 'expo-screen-orientation';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CommentSheet, prefetchWorkComments } from '../CommentSheet';
import { mediaHeaders } from '../douyin';
import { useMobile } from './context';
import { useDouyinSession } from './douyin-session';
import { LibraryScreen, type OpenQueue } from './LibraryScreen';
import { MediaSlot, type MediaControl, type MediaInfo } from './Media';
import { channelOrder, channelRanges, type Scope, type Session, type Source } from './model';
import { SeekRail } from './SeekRail';
import { DanmakuOverlay } from './Danmaku';
import { saveWorkMedia, type SaveKind } from './save-media';
import { FullscreenVideo } from './FullscreenVideo';
import { DanmakuSettings } from './DanmakuSettings';
import { LayoutSettings } from './LayoutSettings';
import { RangePickerSheet } from './RangePickerSheet';
import { formatRangeSummary } from './range-helpers';
import { ArticleFeedChrome, ArticlePreviewCanvas, ArticleReaderOverlay } from './ArticleView';
import { formatRelativeTime } from './article-helpers';

import { FolderSheet } from './FolderSheet';
import { feedChrome, mediaAreaHeight } from './layout';
import { Button, IconButton, ui } from './ui';
import { useSession } from './useSession';
import type { PagerGesture, PagerHandle } from './player-types';
import { FeedPager } from './FeedPager';
import { ActionSheet } from './ActionSheet';
import { CommentButton } from './CommentButton';
import { DouyinOptionsSheet } from './DouyinOptionsSheet';
import { ShareActions } from './WorkActions';
import { usePrefetch } from './usePrefetch';
import { createPlaybackHandoff } from './playback';

type Side = 'feed' | 'author';
const emptyInfo: MediaInfo = { id: '', work: null, data: null, error: '', photos: 1, hasLive: false, musicUnavailable: false, livePhase: 'none', duration: 0 };
function ScrollableCaption({ text, maxHeight, native }: { text: string; maxHeight: number; native?: PagerGesture }) {
  const scrollGesture = useNativeGesture({ disallowInterruption: true, block: native });
  return (
    <GestureDetector gesture={scrollGesture}>
      <ScrollView
        nestedScrollEnabled
        showsVerticalScrollIndicator={false}
        style={[styles.captionScroll, { maxHeight }]}
        contentContainerStyle={styles.captionScrollContent}
      >
        <Text style={styles.description}>{text}</Text>
      </ScrollView>
    </GestureDetector>
  );
}
function QueueRow({ id, index, active, onPress }: { id: string; index: number; active: boolean; onPress: () => void }) {
  const { store } = useMobile(); const { work: readWork } = store;
  const [title, setTitle] = useState(id);
  useEffect(() => { let alive = true; void readWork(id).then(value => { if (alive && value) setTitle(value.title || id); }).catch(() => {}); return () => { alive = false; }; }, [id]);
  return <Pressable onPress={onPress} accessibilityState={{ selected: active }} style={[styles.queueItem, active && { backgroundColor: '#49313e' }]}><Text numberOfLines={1} style={ui.text}>{index + 1} · {title}</Text></Pressable>;
}
export function FeedScreen({ source = 'all', visible = true, initial, scope: suppliedScope, sessionKey, title, bottomInset = 0, onSource, onLocalSync, onImport, onOpen, onBack, onOverlay, onTemporaryClear }: {
  source?: Source; visible?: boolean; initial?: Session; scope?: Scope; sessionKey?: string; title?: string; bottomInset?: number;
  onSource?: (value: Source) => void; onLocalSync?: () => void; onImport: () => void; onOpen: OpenQueue; onBack?: () => void; onOverlay?: (value: boolean) => void; onTemporaryClear?: (value: boolean) => void;
}) {
  const window = useWindowDimensions(); const insets = useSafeAreaInsets(); const focused = useIsFocused();
  const [viewport, setViewport] = useState({ width: 0, height: 0 }); const width = viewport.width || window.width; const height = viewport.height;
  const { preferences, setPreferences, revision, importing, marks, setMark } = useMobile();
  const playbackHeight = mediaAreaHeight(height, insets.bottom, bottomInset, preferences.clear);
  const chrome = feedChrome(playbackHeight, { ...insets, bottom: 0 });
  const isDetail = !onSource;
  const order = channelOrder(source, preferences);
  const positions = !isDetail && order === 'action' ? preferences.positionRanges[source] : undefined;
  const activePeriods = !isDetail && !positions ? channelRanges(source, preferences)[source] : undefined;
  const hasRangeFilter = Boolean(positions || activePeriods?.length);
  const rangeSummary = positions ? `第${positions.start}–${positions.end ?? '末'}条` : formatRangeSummary(activePeriods);
  const seekOffset = isDetail ? preferences.detailSeekOffset : preferences.seekOffset;
  const captionOffset = isDetail ? preferences.detailCaptionOffset : preferences.captionOffset;
  const toolbarOffset = isDetail ? preferences.detailToolbarOffset : preferences.toolbarOffset;
  const commentOffset = isDetail ? preferences.detailCommentOffset : preferences.commentOffset;
  const seekBottom = Math.max(0, chrome.bottom + seekOffset);
  const captionLayout = { bottom: Math.max(4, chrome.captionBottom + captionOffset), left: chrome.left, right: Math.max(70, insets.right + 62) };
  const toolbarLayout = { bottom: Math.max(12, chrome.toolbarBottom + toolbarOffset), right: chrome.right, gap: chrome.gap };
  const commentOnLeft = preferences.commentButtonSide === 'left';
  const leftCommentLayout = { bottom: Math.max(12, chrome.toolbarBottom + 132 + commentOffset), left: Math.max(7, insets.left + 7) };
  const scope = useMemo<Scope>(
    () => suppliedScope ?? { source, order, periods: activePeriods, positions },
    [suppliedScope, source, order, activePeriods, positions],
  );
  const playback = useSession(sessionKey ?? (source === 'all' ? 'home:all' : `home:${source}:${order}`), scope, initial, title || (source === 'all' ? '推荐' : source === 'likes' ? '喜欢' : '收藏'));
  const { session, version, loading, error, checkpoint, moveTo, refresh, reshuffle, watch, suspend, deferWrites } = playback;
  const [moving, setMoving] = useState(false); const mounted = useRef(true);
  const movingRef = useRef(false); const deferredTime = useRef<{ id: string; seconds: number; duration: number } | null>(null);
  const motion = useCallback((value: boolean) => {
    if (!mounted.current) return;
    movingRef.current = value; deferWrites(value); setMoving(value);
    if (!value) { const pending = deferredTime.current; deferredTime.current = null; if (pending?.id === idRef.current) setTime(previous => ({ seconds: pending.seconds, duration: pending.duration > 0 ? pending.duration : previous.duration })); }
  }, [deferWrites]);
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; deferWrites(false); }; }, [deferWrites]);
  const id = session?.ids[session.index] ?? ''; const idRef = useRef(id); idRef.current = id;
  const playbackStateId = useRef(id); const playbackIds = useRef(session?.ids); playbackIds.current = session?.ids;
  const [side, setSide] = useState<Side>('feed'); const [prepared, setPrepared] = useState(false);
  const [info, setInfo] = useState<MediaInfo>(emptyInfo); const [paused, setPaused] = useState(false); const [edgeHeld, setEdgeHeld] = useState(false); const [seeking, setSeeking] = useState(false); const [pinching, setPinching] = useState(false);
  const [boostLocked, setBoostLocked] = useState(false); const [boostTarget, setBoostTarget] = useState(false);
  const boostActive = useRef(false);
  const toggleBoostLock = useCallback((workId: string) => {
    if (idRef.current !== workId || !boostActive.current || AppState.currentState !== 'active') return;
    setPaused(false); setBoostLocked(value => !value);
  }, []);
  const [previews, setPreviews] = useState<Record<string, MediaInfo>>({});
  const [photoPage, setPhotoPage] = useState<{ id: string; index: number } | null>(null); const [time, setTime] = useState({ seconds: 0, duration: 0 }); const [readyId, setReadyId] = useState('');
  const [comments, setComments] = useState(false); const [panel, setPanel] = useState<'options' | 'queue' | 'share' | null>(null); const [avatarFailed, setAvatarFailed] = useState(false);
  const [commentsClosing, setCommentsClosing] = useState(false); const [commentCloseRequest, setCommentCloseRequest] = useState(0);
  const [groupId, setGroupId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false); const [fullscreen, setFullscreen] = useState(false); const [fullscreenStart, setFullscreenStart] = useState(0); const fullscreenTimeRef = useRef<(() => number) | null>(null); const [danmakuSettings, setDanmakuSettings] = useState(false); const [layoutSettings, setLayoutSettings] = useState(false); const [rangeOpen, setRangeOpen] = useState(false); const [articleOpen, setArticleOpen] = useState(false); const [seekSeq, setSeekSeq] = useState(0);
  const [foreground, setForeground] = useState(AppState.currentState !== 'background' && AppState.currentState !== 'inactive');
  const x = useSharedValue(0); const photoX = useSharedValue(0); const mediaHeight = useSharedValue(height); const heart = useSharedValue(0);
  const mediaTargetHeight = comments && !commentsClosing ? height * 0.3 : playbackHeight;
  const mediaLayoutKey = `${width}:${height}:${mediaTargetHeight}`;
  const [settledMediaKey, setSettledMediaKey] = useState('');
  const allowZoom = !comments && settledMediaKey === mediaLayoutKey;
  const pager = useRef<PagerHandle | null>(null); const control = useRef<MediaControl | null>(null);
  const handoff = useMemo(createPlaybackHandoff, []);
  const targetPlayback = useCallback((index: number | null, requestedAt?: number) => handoff.prepare(index === null ? null : playbackIds.current?.[index] ?? null, requestedAt), [handoff]);
  const commitPlayback = useCallback((index: number, arrivedAt?: number) => {
    const workId = playbackIds.current?.[index];
    if (workId) {
      if (control.current?.id !== workId) control.current?.silence?.();
      handoff.arrive(workId, arrivedAt);
    }
    moveTo(index);
  }, [handoff, moveTo]);
  const pendingAuto = useRef<string | null>(null);
  const current = info.id === id ? info : previews[id] ?? emptyInfo;
  const requestedPhoto = photoPage?.id === id ? photoPage.index : session?.point?.kind === 'gallery' ? session.point.value : 0;
  const photo = current.data && 'images' in current.data ? Math.max(0, Math.min(current.photos - 1, requestedPhoto)) : requestedPhoto;
  const article = current.data && 'images' in current.data ? current.data.article : undefined;
  const gallery = article ? current.photos > 1 : current.data ? 'images' in current.data : current.work?.kind !== 'video' && Boolean(current.work);
  const videoUri = current.data && 'candidates' in current.data ? current.data.candidates[0] ?? '' : '';
  const boostable = !article && (!gallery || current.hasLive);
  const boosted = playbackStateId.current === id && (edgeHeld || boostLocked) && boostable;
  const mediaPaused = playbackStateId.current === id && paused && !(edgeHeld && boostable);
  const chromeHidden = preferences.clear || edgeHeld || seeking;
  const playing = focused && visible && foreground && height > 0 && side === 'feed' && !importing && !loading && panel === null && !groupId && !fullscreen;
  const interactive = playing && !comments && !seeking && !articleOpen;
  boostActive.current = interactive && !pinching;
  usePrefetch(session?.ids, session?.index ?? 0, interactive && !pinching);
  useEffect(() => { if (!playing) suspend(); }, [playing, suspend]);
  useEffect(() => { if (playing && (gallery || Boolean(article)) && readyId === id && current.data && !current.error) watch(id, { kind: 'gallery', value: photo }); }, [playing, gallery, article, readyId, id, current.data, current.error, photo, watch]);
  const dataRevision = useRef(revision);
  const wasHidden = useRef(!visible || !focused);
  useEffect(() => {
    if (dataRevision.current === revision) return;
    if (!isDetail && source !== 'all' && (!focused || !visible)) return;
    const changedOffscreen = wasHidden.current;
    dataRevision.current = revision;
    if (session && (!session.ids.length || (changedOffscreen && !isDetail && source !== 'all'))) void refresh();
  }, [revision, session, refresh, focused, visible, isDetail, source]);
  useEffect(() => { wasHidden.current = !visible || !focused; }, [visible, focused]);
  useLayoutEffect(() => {
    playbackStateId.current = id;
    setPaused(false); setEdgeHeld(false); setBoostLocked(false); setBoostTarget(false); setPinching(false); setSeeking(false); setReadyId(''); setAvatarFailed(false); setTime({ seconds: 0, duration: 0 });
    setPrepared(false); setFullscreen(false); setArticleOpen(false);
  }, [id]);
  useEffect(() => { const subscription = AppState.addEventListener('change', state => { setForeground(state === 'active'); if (state !== 'active') { setEdgeHeld(false); setBoostLocked(false); setBoostTarget(false); setPinching(false); } }); return () => subscription.remove(); }, []);
  useEffect(() => { if (!visible || !focused) { setComments(false); setPanel(null); setEdgeHeld(false); setBoostLocked(false); setBoostTarget(false); setPinching(false); setGroupId(null); setArticleOpen(false); setRangeOpen(false); } }, [visible, focused]);
  useEffect(() => { onTemporaryClear?.((edgeHeld || seeking) && visible && focused && foreground && side === 'feed'); return () => onTemporaryClear?.(false); }, [edgeHeld, seeking, visible, focused, foreground, side, onTemporaryClear]);
  useEffect(() => { onOverlay?.(side !== 'feed' || articleOpen); return () => onOverlay?.(false); }, [side, articleOpen, onOverlay]);
  const receiveInfo = useCallback((value: MediaInfo) => {
    setPreviews(previous => Object.fromEntries([...Object.entries(previous).filter(([key]) => key !== value.id).slice(-7), [value.id, value]]));
    if (value.id !== idRef.current) return;
    setInfo(value);
  }, []);
  const receiveTime = useCallback((workId: string, seconds: number, duration: number, force: boolean) => {
    if (workId !== idRef.current) return;
    if (movingRef.current) deferredTime.current = { id: workId, seconds, duration };
    else setTime(previous => ({ seconds, duration: duration > 0 ? duration : previous.duration }));
    if (!force && seconds > 0) watch(workId, { kind: 'video', value: seconds });
    checkpoint(workId, { kind: 'video', value: seconds }, force);
  }, [checkpoint, watch]);
  const ready = useCallback((workId: string) => { if (idRef.current === workId) setReadyId(workId); }, []);
  const pause = useCallback(() => setPaused(true), []);
  const closeComments = useCallback(() => { setComments(false); setCommentsClosing(false); }, []);
  const beginCommentClose = useCallback(() => setCommentsClosing(true), []);
  function openComments() { setCommentsClosing(false); setCommentCloseRequest(0); setComments(true); }
  function closeSide() { x.value = withTiming(0, { duration: 210 }); setSide('feed'); setPrepared(false); }
  function openSide(value: 'author') { setPrepared(true); setSide(value); x.value = withTiming(-width, { duration: 210 }); }
  useEffect(() => {
    if (!visible || !focused) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (articleOpen) { setArticleOpen(false); return true; }
      if (side !== 'feed') { closeSide(); return true; }
      return false;
    }); return () => subscription.remove();
  }, [side, articleOpen, visible, focused]);
  const authorPan = usePanGesture({ enabled: side === 'author', activeOffsetX: [-18, 18], failOffsetY: [-14, 14],
    onUpdate: e => { 'worklet'; x.value = -width + Math.max(0, Math.min(width, e.translationX)); },
    onDeactivate: e => { 'worklet'; if (!e.canceled && (e.translationX > width / 3 || e.velocityX > 750)) scheduleOnRN(closeSide); else x.value = withTiming(-width); },
  });
  const feedStyle = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  const authorStyle = useAnimatedStyle(() => ({ transform: [{ translateX: width + x.value }] }));
  const heightStyle = useAnimatedStyle(() => ({ height: mediaHeight.value }));
  const heartStyle = useAnimatedStyle(() => ({ opacity: heart.value, transform: [{ scale: 0.7 + heart.value * 0.6 }, { rotate: '-15deg' }] }));
  const previousViewport = useRef('');
  useLayoutEffect(() => {
    const viewportKey = `${width}:${height}`;
    if (previousViewport.current !== viewportKey) { mediaHeight.value = mediaTargetHeight; setSettledMediaKey(mediaLayoutKey); }
    else { setSettledMediaKey(''); mediaHeight.value = withTiming(mediaTargetHeight, { duration: 250 }, done => { if (done) scheduleOnRN(setSettledMediaKey, mediaLayoutKey); }); }
    previousViewport.current = viewportKey;
  }, [width, height, mediaTargetHeight, mediaLayoutKey, mediaHeight]);
  useEffect(() => () => cancelAnimation(mediaHeight), [mediaHeight]);
  // Resize the same route without retaining an offset measured on the old screen.
  useLayoutEffect(() => { cancelAnimation(x); x.value = side === 'author' ? -width : 0; }, [width]);
  const [captionOpen, setCaptionOpen] = useState(false);
  useEffect(() => { setCaptionOpen(false); }, [id]);
  const { request: commentRequest, loggedIn: commentLoggedIn, checkLogin: checkCommentLogin } = useDouyinSession();
  const checkedCommentLogin = useRef(false);
  useEffect(() => {
    if (!preferences.prefetchComments || !playing || checkedCommentLogin.current) return;
    checkedCommentLogin.current = true;
    if (!commentLoggedIn) void checkCommentLogin(true);
  }, [preferences.prefetchComments, playing, commentLoggedIn, checkCommentLogin]);
  useEffect(() => {
    if (!preferences.prefetchComments || !playing || !id) return;
    const timer = setTimeout(() => {
      void prefetchWorkComments(id, { loggedIn: commentLoggedIn, request: commentRequest });
    }, 350);
    return () => clearTimeout(timer);
  }, [preferences.prefetchComments, playing, id, commentLoggedIn, commentRequest]);
  const captionText = current.work?.title || current.data?.title || '抖音作品';
  const liked = marks[id]?.liked ?? current.work?.liked ?? false;
  const saved = marks[id]?.saved ?? current.work?.saved ?? false;
  const like = useCallback(() => { if (id && current.work) { if (!liked) setMark(id, 'liked', true); heart.value = 1; heart.value = withTiming(0, { duration: 750 }); } }, [id, current.work, liked, setMark, heart]);
  const changePhoto = useCallback((index: number) => { setPhotoPage({ id, index }); checkpoint(id, { kind: 'gallery', value: index }, true); }, [id, checkpoint]);
  const togglePause = useCallback(() => setPaused(value => !value), []);
  const holdOptions = useCallback(() => setPanel('options'), []);
  const next = useCallback(() => {
    if (!session || comments || panel || !playing || paused) return false;
    if (pinching || moving || pager.current?.isMoving?.()) { pendingAuto.current = id; return true; }
    if (session.index + 1 < session.ids.length) return pager.current?.go(session.index + 1) ?? false;
    if (!onBack && source === 'all') { void refresh(); return true; }
    return false;
  }, [session, comments, panel, playing, paused, pinching, moving, id, onBack, source, refresh]);
  useEffect(() => {
    if (paused) { pendingAuto.current = null; return; }
    if (pinching || moving || !playing || !pendingAuto.current) return;
    const pending = pendingAuto.current; pendingAuto.current = null;
    if (pending === id && preferences.auto && !next()) setPaused(true);
  }, [pinching, moving, playing, paused, id, preferences.auto, next]);
  function retry() { setPaused(false); control.current?.retry(); }
  const openFullscreen = useCallback(() => {
    if (!videoUri) return;
    const exactStart = control.current?.getTime?.() ?? time.seconds;
    setFullscreenStart(Math.max(0, exactStart));
    setPaused(true);
    setFullscreen(true);
    void ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE).catch(() => {});
  }, [videoUri, time.seconds]);
  const closeFullscreen = useCallback((finalSeconds?: number) => {
    const exact = typeof finalSeconds === 'number' && Number.isFinite(finalSeconds)
      ? Math.max(0, finalSeconds)
      : Math.max(0, fullscreenTimeRef.current?.() ?? fullscreenStart);
    control.current?.seek?.(exact);
    setTime(previous => ({ ...previous, seconds: exact }));
    setSeekSeq(value => value + 1);
    setFullscreen(false);
    setPaused(false);
    void ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
  }, [fullscreenStart]);
  async function doSave(kind: SaveKind) {
    if (!current.data || saving) return;
    setSaving(true);
    try { const message = await saveWorkMedia(current.data, kind); Alert.alert('保存成功', message); }
    catch (failure) { Alert.alert('保存失败', failure instanceof Error ? failure.message : '请稍后重试。'); }
    finally { setSaving(false); }
  }
  useEffect(() => { if (!visible || !focused) { setFullscreen(false); } }, [visible, focused]);
  useEffect(() => () => { void ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {}); }, []);
  const author = current.data?.author || current.work?.author || '未知作者';
  const authorGroup = current.work?.author || author;
  const countLabel = (value: number | undefined, fallback: string) => value === undefined ? fallback : value >= 10000 ? `${(value / 10000).toFixed(1)}万` : String(value);
  function openAuthorWork(value: Session, selectedScope: Scope, label: string) { onOpen(value, selectedScope, label); }
  const danmakuTop = comments && !commentsClosing ? insets.top + 6 : chrome.top + 50;
  const danmakuHeight = Math.max(40, mediaTargetHeight - danmakuTop);
  const renderChrome = (workId: string, active: boolean, native?: PagerGesture) => !active ? <View pointerEvents="none" style={StyleSheet.absoluteFill}>
    {!chromeHidden && previews[workId]?.work && <><View style={[styles.caption, captionLayout]}><Text style={styles.author}>@{previews[workId].work?.author}</Text><Text pointerEvents="none" numberOfLines={3} style={styles.description}>{previews[workId].work?.title}</Text></View>
      {commentOnLeft && <View style={[styles.leftComment, leftCommentLayout]}><View style={styles.tool}><View style={ui.icon}><Ionicons name="chatbubble-ellipses" size={33} color="#fff" /></View><Text style={styles.toolLabel}>{countLabel(previews[workId].data?.statistics?.comments, '评论')}</Text></View></View>}
      <View style={[styles.toolbar, toolbarLayout]}><View style={styles.avatar}><Text style={ui.text}>{previews[workId].work?.author.slice(0, 1)}</Text></View>
        <View style={styles.tool}><View style={ui.icon}><Ionicons name="heart" size={34} color={(marks[workId]?.liked ?? previews[workId].work?.liked) ? '#fc2f56' : '#fff'} /></View><Text style={styles.toolLabel}>{countLabel(previews[workId].data?.statistics?.likes, '喜欢')}</Text></View>
        {!commentOnLeft && <View style={styles.tool}><View style={ui.icon}><Ionicons name="chatbubble-ellipses" size={33} color="#fff" /></View><Text style={styles.toolLabel}>{countLabel(previews[workId].data?.statistics?.comments, '评论')}</Text></View>}
        <View style={styles.tool}><View style={ui.icon}><Ionicons name="star" size={34} color={(marks[workId]?.saved ?? previews[workId].work?.saved) ? '#ffc345' : '#fff'} /></View><Text style={styles.toolLabel}>{countLabel(previews[workId].data?.statistics?.favorites, '收藏')}</Text></View>
        <View style={styles.tool}><View style={ui.icon}><Ionicons name="arrow-redo" size={33} color="#fff" /></View><Text style={styles.toolLabel}>{countLabel(previews[workId].data?.statistics?.shares, '分享')}</Text></View>
      </View></>}
  </View> : <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
    {preferences.danmaku && <DanmakuOverlay workId={workId} seconds={time.seconds} durationMs={Math.round((time.duration > 0 ? time.duration : current.duration) * 1000)} playing={playing && !mediaPaused} playbackRate={boosted ? 2 : preferences.rate} seekKey={seekSeq} width={width} height={danmakuHeight} top={danmakuTop} opacity={preferences.danmakuOpacity} fontSize={preferences.danmakuFontSize} speed={preferences.danmakuSpeed} lines={preferences.danmakuLines} />}
    {!gallery && !article && <SeekRail native={native} enabled={playing && !comments && !pinching && !edgeHeld} seconds={time.seconds} duration={time.duration} paused={paused} clear={chromeHidden} bottom={seekBottom} hitExpand={preferences.seekHitExpand} showHitArea={layoutSettings}
      onBegin={() => { setSeeking(true); setEdgeHeld(false); }} onCancel={() => setSeeking(false)}
      onCommit={seconds => { control.current?.seek?.(seconds); setPaused(false); setSeeking(false); setSeekSeq(value => value + 1); }} />}
    {!comments && !chromeHidden && <>
      {article && <ArticleFeedChrome buttonText={article.buttonText} bottom={captionLayout.bottom + 54} onRead={() => setArticleOpen(true)} />}
      <View style={[styles.caption, captionLayout]} pointerEvents="box-none">
        <Text pointerEvents="none" style={styles.author}>@{author}</Text>
        {article ? <View pointerEvents="none" style={styles.articleTagRow}><View style={styles.articleTagPill}><Ionicons name="document-text-outline" size={11} color="#fff" /><Text style={styles.articleTagText}>文章</Text></View>{formatRelativeTime(article.publishedAt) ? <Text style={styles.articleTimeText}>· {formatRelativeTime(article.publishedAt)}</Text> : null}{current.musicUnavailable ? <Text style={styles.articleTimeText}>· 配乐暂不可用</Text> : null}</View> : <>
          {!gallery && captionOpen ? (
            <ScrollableCaption text={captionText} maxHeight={Math.max(120, Math.min(240, Math.round(playbackHeight * 0.34)))} native={native} />
          ) : (
            <Text pointerEvents="none" numberOfLines={3} style={styles.description}>{captionText}</Text>
          )}
          {(captionText.length > 50 || captionText.split('\n').length > 3) && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gallery ? '展开图文全文与评论区' : (captionOpen ? '收起文案' : '展开全部文案')}
              onPress={() => { if (gallery) setArticleOpen(true); else setCaptionOpen(value => !value); }}
              hitSlop={8}
              style={styles.captionToggleBtn}
            >
              <Text style={styles.captionToggle}>{!gallery && captionOpen ? '收起' : '展开'}</Text>
            </Pressable>
          )}
          {gallery && <Text pointerEvents="none" style={styles.note}>{current.livePhase === 'loading' ? '正在准备实况片段…' : current.hasLive ? '实况图集' : current.work?.kind === 'live-gallery' ? '当前页无可用实况片段' : '图集'}{current.musicUnavailable ? ' · 配乐暂不可用' : ''}</Text>}
        </>}
      </View>
      {commentOnLeft && (
        <View style={[styles.leftComment, leftCommentLayout]}>
          <CommentButton
            side="left"
            label={countLabel(current.data?.statistics?.comments, '评论')}
            longPressSwitchEnabled={preferences.commentLongPressSwitch}
            native={native}
            onPress={openComments}
            onSwitchSide={() => { void setPreferences({ commentButtonSide: 'right' }); }}
          />
        </View>
      )}
      <View style={[styles.toolbar, toolbarLayout]}>
        <Pressable accessibilityLabel="打开作者页" onPress={() => openSide('author')} style={styles.avatar}>{current.data?.authorAvatar && !avatarFailed ? <Image source={{ uri: current.data.authorAvatar, headers: mediaHeaders }} style={{ width: 42, height: 42, borderRadius: 21 }} onError={() => setAvatarFailed(true)} /> : <Text style={ui.text}>{author.slice(0, 1)}</Text>}</Pressable>
        <View style={styles.tool}><IconButton name="heart" label="切换本机喜欢" size={34} color={liked ? '#fc2f56' : '#fff'} onPress={() => { if (current.work) setMark(id, 'liked', !liked); }} /><Text style={styles.toolLabel}>{countLabel(current.data?.statistics?.likes, '喜欢')}</Text></View>
        {!commentOnLeft && (
          <CommentButton
            side="right"
            label={countLabel(current.data?.statistics?.comments, '评论')}
            longPressSwitchEnabled={preferences.commentLongPressSwitch}
            native={native}
            onPress={openComments}
            onSwitchSide={() => { void setPreferences({ commentButtonSide: 'left' }); }}
          />
        )}
        <View style={styles.tool}><IconButton name="star" label="切换本机收藏，长按管理收藏夹" size={34} color={saved ? '#ffc345' : '#fff'} onPress={() => { if (current.work) setMark(id, 'saved', !saved); }} onLongPress={() => { if (current.work) setGroupId(id); }} /><Text style={styles.toolLabel}>{countLabel(current.data?.statistics?.favorites, '收藏')}</Text></View>
        <View style={styles.tool}><IconButton name="arrow-redo" label="分享公开作品链接" size={33} onPress={() => setPanel('share')} /><Text style={styles.toolLabel}>{countLabel(current.data?.statistics?.shares, '分享')}</Text></View>
      </View>
      {gallery && current.photos > 1 && <Text style={[styles.photo, { top: chrome.top + 70, right: Math.max(20, insets.right) }]}>{photo + 1} / {current.photos}</Text>}
      {gallery && current.photos > 1 && <View pointerEvents="none" style={[styles.segments, { bottom: chrome.bottom + 7 }]}>{Array.from({ length: Math.min(current.photos, 20) }, (_, index) => <View key={index} style={[styles.segment, index <= photo && styles.segmentActive]} />)}</View>}
    </>}
    {paused && !edgeHeld && !comments && <View pointerEvents="none" style={styles.pause}><Ionicons name="play" size={68} color="#ffffffbb" /></View>}
    {edgeHeld && boostable && <View pointerEvents="none" style={[styles.boostDrop, boostTarget && styles.boostDropArmed]}><Ionicons name={boostLocked ? 'lock-open-outline' : 'lock-closed-outline'} size={24} color="#fff" /><Text style={ui.text}>{boostTarget ? boostLocked ? '松手恢复正常' : '松手锁定 2×' : boostLocked ? '下滑恢复正常' : '下滑锁定 2×'}</Text></View>}
    {boostLocked && boostable && !edgeHeld && !comments && !chromeHidden && <Pressable accessibilityRole="button" accessibilityLabel="解除二倍速锁定" onPress={() => setBoostLocked(false)} style={[styles.boostBadge, { top: chrome.top + 52 }]}><Ionicons name="lock-closed" size={11} color="#ffffffc9" /><Text style={styles.boostLabel}>2× 已锁定</Text></Pressable>}
    {current.error && !edgeHeld && <View style={styles.failure}><Text style={ui.text}>{current.error}</Text><Button title="重试取链" onPress={retry} /></View>}
  </View>;
  return <View style={styles.root} onLayout={event => { const { width, height } = event.nativeEvent.layout; setViewport(previous => previous.width === width && previous.height === height ? previous : { width, height }); }}>
    {focused && visible && <StatusBar barStyle="light-content" hidden={chromeHidden} />}
    <Animated.View style={[StyleSheet.absoluteFill, styles.feed, feedStyle]}>
      {session?.ids.length ? playbackHeight > 0 ? <FeedPager key={version} ref={pager} ids={session.ids} index={session.index} width={width} height={playbackHeight}
        enabled={interactive} gallery={gallery} boostable={boostable} photo={photo} photos={current.photos} photoX={photoX} x={x}
        onCommit={commitPlayback} onPlaybackTarget={targetPlayback} onPhoto={changePhoto} onSide={setSide} onPrepare={setPrepared} onMotion={motion}
        onTap={togglePause} onLike={like} onHold={holdOptions} onBoost={setEdgeHeld} onBoostTarget={setBoostTarget} onBoostLock={toggleBoostLock} onPinch={setPinching}
        renderMedia={(workId, active, warm, retain = true) => <Animated.View style={[styles.media, heightStyle]}><MediaSlot id={workId} current={active} retained={active && focused && visible} preserve={retain && focused && visible && foreground} active={active && playing} warm={warm && playing} prepare={!moving && readyId === id}
          paused={mediaPaused} boosted={boosted} seeking={false} auto={preferences.auto} rate={preferences.rate} point={active ? session.point : null}
          photo={active ? photo : 0} photoX={photoX} width={width} height={mediaTargetHeight} allowZoom={allowZoom} revision={revision} control={control} handoff={handoff}
          renderArticle={(art, coverUri, markReady, slotActive, slotPaused) => <ArticlePreviewCanvas article={art} coverUri={coverUri} width={width} height={mediaTargetHeight} active={slotActive} paused={slotPaused || articleOpen} onReady={markReady} />}
          onInfo={receiveInfo} onTime={receiveTime} onReady={ready} onEnd={next} onPause={pause} /></Animated.View>}
        renderChrome={renderChrome} /> : <View style={styles.empty}><ActivityIndicator color="#fff" /></View> : <View style={styles.empty}>
          {loading ? <ActivityIndicator color="#fff" /> : <><Ionicons name="heart-outline" size={65} color="#fc2f56" /><Text style={[ui.title, { fontSize: 23 }]}>把喜欢，再喜欢一遍。</Text><Text style={ui.muted}>{hasRangeFilter ? '当前轮播范围内暂无作品' : '当前频道暂无作品'}</Text>{hasRangeFilter && <Button title="调整轮播范围" selected onPress={() => setRangeOpen(true)} />}{onLocalSync && <Button title="手机本地登录并更新视频" selected={!hasRangeFilter} onPress={onLocalSync} />}<Button title="导入清单" selected={!hasRangeFilter && !onLocalSync} onPress={onImport} /><Button title="刷新当前频道" onPress={() => void refresh()} />{preferences.clear && <Button title="退出清屏" onPress={() => setPreferences({ clear: false })} />}</>}
        </View>}
      {!comments && !chromeHidden && <View pointerEvents="box-none" style={[styles.header, { top: chrome.top, left: Math.max(5, insets.left), right: Math.max(5, insets.right) }]}>
        {onBack
          ? <IconButton name="chevron-back" size={22} color="#ffffffb3" label="返回内容库" onPress={onBack} />
          : preferences.showHomeTopControls
            ? <Pressable accessibilityRole="button" accessibilityLabel="筛选轮播范围" onPress={() => setRangeOpen(true)} hitSlop={10} style={[styles.rangeToggle, hasRangeFilter && styles.rangeToggleOn]}>
                <Ionicons name="calendar-outline" size={13} color={hasRangeFilter ? '#ffffff' : '#ffffffb3'} />
                <Text style={[styles.rangeToggleText, hasRangeFilter && styles.rangeToggleTextOn]}>{hasRangeFilter ? '已筛选' : '范围'}</Text>
              </Pressable>
            : <View style={styles.headerSpacer} />}
        {onSource ? <View style={styles.channels}>{([['all','推荐'],['likes','喜欢'],['favorites','收藏']] as const).map(([key, label]) => <Pressable key={key} style={styles.channelTab} onPress={() => { if (key !== source) onSource(key); else void refresh(); }}><Text style={[styles.channel, key === source && styles.channelActive]}>{label}</Text>{key === source && <View style={styles.channelUnderline} />}</Pressable>)}</View> : <Text style={ui.text}>{title || '回看'}</Text>}
        {preferences.showHomeTopControls
          ? <Pressable accessibilityRole="button" accessibilityLabel={preferences.danmaku ? '关闭弹幕' : '开启弹幕'} onPress={() => setPreferences({ danmaku: !preferences.danmaku })} hitSlop={10} style={[styles.danmakuToggle, preferences.danmaku && styles.danmakuToggleActive]}>
              <Text style={[styles.danmakuToggleText, preferences.danmaku && styles.danmakuToggleOn]}>弹</Text>
            </Pressable>
          : <View style={styles.headerSpacer} />}
      </View>}
      {error && !chromeHidden && <Pressable style={[styles.error, { top: chrome.top + 65 }]} onPress={() => void refresh()}><Text style={ui.error}>{error} · 点按重试</Text></Pressable>}
      {!chromeHidden && <Animated.View pointerEvents="none" style={[styles.heart, heartStyle]}><Ionicons name="heart" size={110} color="#fc2f56" /></Animated.View>}
    </Animated.View>
    <GestureDetector gesture={authorPan}><Animated.View pointerEvents={side === 'author' ? 'auto' : 'none'} style={[StyleSheet.absoluteFill, ui.screen, { paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }, authorStyle]}>
      <View style={styles.authorHeader}><IconButton name="chevron-back" label="返回播放" onPress={closeSide} /><Text style={ui.text}>作者</Text><View style={ui.icon} /></View>
      <LibraryScreen key={`${authorGroup}:${current.data?.authorSecUid ?? ''}`} author={authorGroup} authorSecUid={current.data?.authorSecUid} visible={focused && visible && (side === 'author' || prepared)} onOpen={openAuthorWork} />
    </Animated.View></GestureDetector>
    {(article || (gallery && articleOpen)) && (
      <ArticleReaderOverlay
        visible={articleOpen}
        workId={id}
        article={article}
        heroUri={article ? article.headerImages[0] : (current.data && 'images' in current.data ? current.data.images[photo]?.candidates[0] : current.work?.coverUrl ?? undefined)}
        metaLabel={article ? undefined : (current.photos > 1 ? `图文 · 第 ${photo + 1} / ${current.photos} 张` : '图文')}
        title={article ? article.title : ''}
        bodyText={article ? (article.body || article.abstract) : captionText}
        author={author}
        authorAvatar={current.data?.authorAvatar}
        commentsCount={current.data?.statistics?.comments}
        topInset={insets.top}
        bottomInset={insets.bottom}
        liked={liked}
        saved={saved}
        likesLabel={countLabel(current.data?.statistics?.likes, '喜欢')}
        commentsLabel={countLabel(current.data?.statistics?.comments, '评论')}
        favoritesLabel={countLabel(current.data?.statistics?.favorites, '收藏')}
        sharesLabel={countLabel(current.data?.statistics?.shares, '分享')}
        onClose={() => setArticleOpen(false)}
        onAuthor={() => { setArticleOpen(false); openSide('author'); }}
        onLike={() => { if (current.work) setMark(id, 'liked', !liked); }}
        onFavorite={() => { if (current.work) setMark(id, 'saved', !saved); }}
        onFavoriteLongPress={() => { if (current.work) setGroupId(id); }}
        onShare={() => setPanel('share')}
      />
    )}
    <Modal transparent visible={comments} animationType="none" onRequestClose={() => setCommentCloseRequest(value => value + 1)}>
      <GestureHandlerRootView style={{ flex: 1 }}><Pressable accessibilityLabel="关闭评论" style={StyleSheet.absoluteFill} onPress={() => setCommentCloseRequest(value => value + 1)} />
        {comments && id && <CommentSheet key={id} workId={id} height={height * 0.7} closeRequest={commentCloseRequest} onClosing={beginCommentClose} onClose={closeComments} />}
      </GestureHandlerRootView>
    </Modal>
    <Modal transparent visible={fullscreen} animationType="fade" onRequestClose={() => closeFullscreen()}>
      <View style={styles.fsRoot}>
        {fullscreen && videoUri ? (
          <FullscreenVideo
            workId={id}
            uri={videoUri}
            startSeconds={fullscreenStart}
            initialDuration={time.duration > 0 ? time.duration : current.duration}
            rate={preferences.rate}
            danmaku={preferences.danmaku}
            danmakuOpacity={preferences.danmakuOpacity}
            danmakuFontSize={preferences.danmakuFontSize}
            danmakuSpeed={preferences.danmakuSpeed}
            danmakuLines={preferences.danmakuLines}
            timeGetterRef={fullscreenTimeRef}
            onClose={closeFullscreen}
          />
        ) : null}
      </View>
    </Modal>
    <DanmakuSettings visible={danmakuSettings} onClose={() => setDanmakuSettings(false)} preferences={preferences} onChange={patch => setPreferences(patch)} />
    <LayoutSettings visible={layoutSettings} initialMode={isDetail ? 'detail' : 'home'} onClose={() => setLayoutSettings(false)} preferences={preferences} onChange={patch => setPreferences(patch)} />
    {!isDetail && <RangePickerSheet visible={rangeOpen} initialSource={source} onClose={() => setRangeOpen(false)} />}
    <DouyinOptionsSheet
      visible={panel === 'options'}
      workId={id}
      actionDateSource={scope.orderSource ?? scope.source}
      preferences={preferences}
      isDetail={isDetail}
      hasRangeFilter={hasRangeFilter}
      rangeSummary={rangeSummary}
      queueCount={session?.ids.length ?? 0}
      canFullscreen={!gallery && Boolean(videoUri)}
      canSaveVideo={Boolean(current.data && 'candidates' in current.data && current.data.candidates.length > 0)}
      canSaveImages={Boolean(current.data && 'images' in current.data && current.data.images.length > 0)}
      canSaveAudio={Boolean(current.data && current.data.musicCandidates && current.data.musicCandidates.length > 0)}
      saving={saving}
      onClose={() => setPanel(null)}
      onSelectRate={rate => { setBoostLocked(false); void setPreferences({ rate }); }}
      onToggleClear={() => { const nextClear = !preferences.clear; void setPreferences({ clear: nextClear }); if (nextClear) setPanel(null); }}
      onToggleAuto={() => { void setPreferences({ auto: !preferences.auto }); }}
      onOpenFullscreen={() => { setPanel(null); openFullscreen(); }}
      onSave={kind => { void doSave(kind); }}
      onOpenRange={() => { setPanel(null); setRangeOpen(true); }}
      onOpenDanmaku={() => { setPanel(null); setDanmakuSettings(true); }}
      onOpenLayout={() => { setPanel(null); setLayoutSettings(true); }}
      onOpenQueue={() => setPanel('queue')}
      onReshuffle={() => { setPanel(null); reshuffle(); }}
      onRetry={() => { setPanel(null); retry(); }}
    />
    <ActionSheet visible={panel === 'queue' || panel === 'share'} title={panel === 'queue' ? '播放队列' : '分享作品'} onClose={() => setPanel(null)}>
      {panel === 'queue' ? (
        <>
          <View style={styles.panelHeading}>
            <Text style={ui.title}>播放队列 · {session?.ids.length ?? 0}</Text>
            <Button title="返回" onPress={() => setPanel('options')} />
          </View>
          <FlatList
            data={session?.ids ?? []}
            initialNumToRender={12}
            keyExtractor={item => item}
            style={{ maxHeight: height * 0.5 }}
            renderItem={({ item, index }) => <QueueRow id={item} index={index} active={index === session?.index} onPress={() => { setPanel(null); moveTo(index); }} />}
          />
        </>
      ) : (
        <ShareActions key={id} id={id} title={current.work?.title || current.data?.title || '抖音作品'} gallery={gallery} onShared={() => setPanel(null)} />
      )}
    </ActionSheet>
    {groupId && <FolderSheet workId={groupId} onClose={() => setGroupId(null)} />}
  </View>;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#151723', overflow: 'hidden' }, feed: { backgroundColor: '#000' }, media: { position: 'absolute', left: 0, right: 0, top: 0 },
  empty: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 20, padding: 30 },
  header: { position: 'absolute', top: 0, left: 5, right: 5, height: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', zIndex: 5 },
  headerSpacer: { width: 44, height: 44 },
  channels: { flexDirection: 'row', alignItems: 'center', gap: 22 }, channelTab: { height: 44, justifyContent: 'center', paddingBottom: 5 },
  channel: { color: '#ffffff70', fontSize: 14.5, lineHeight: 20, fontWeight: '500', textShadowColor: '#0003', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 2 }, channelActive: { color: '#ffffffd9', fontSize: 15, fontWeight: '600' },
  channelUnderline: { position: 'absolute', bottom: 5, alignSelf: 'center', width: 18, height: 2, borderRadius: 2, backgroundColor: '#ffffffbf' },
  danmakuToggle: { width: 30, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: '#ffffff14' }, danmakuToggleText: { color: '#ffffff8c', fontSize: 12, fontWeight: '600' }, danmakuToggleOn: { color: '#ffffff' }, danmakuToggleActive: { backgroundColor: '#ffffff26' },
  rangeToggle: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 26, paddingHorizontal: 8, borderRadius: 13, backgroundColor: '#ffffff14' }, rangeToggleOn: { backgroundColor: '#ffffff26' }, rangeToggleText: { color: '#ffffffb3', fontSize: 11.5, fontWeight: '600' }, rangeToggleTextOn: { color: '#ffffff' },
  caption: { position: 'absolute', left: 12, right: 78, zIndex: 4 },
  captionScroll: { borderRadius: 10, backgroundColor: '#00000048', paddingHorizontal: 8, paddingVertical: 6 },
  captionScrollContent: { paddingBottom: 4 },
  captionToggleBtn: { alignSelf: 'flex-start', paddingVertical: 2, paddingRight: 8 },
  author: { color: '#fff', fontSize: 17, lineHeight: 23, fontWeight: '600', marginBottom: 8, textShadowColor: '#0005', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 2 },
  description: { color: '#ffffffe6', fontSize: 15.5, lineHeight: 22, textShadowColor: '#0005', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 2 }, captionToggle: { color: '#ffffffcc', fontSize: 13, fontWeight: '600', marginTop: 3, textShadowColor: '#0005', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 2 }, note: { color: '#ddd', fontSize: 10, marginTop: 5 },
  toolbar: { position: 'absolute', right: 7, alignItems: 'center', zIndex: 5, overflow: 'visible' },
  leftComment: { position: 'absolute', left: 7, alignItems: 'center', zIndex: 5, overflow: 'visible' },
  avatar: { width: 46, height: 46, borderRadius: 23, borderWidth: 1.5, borderColor: '#fff', alignItems: 'center', justifyContent: 'center', backgroundColor: '#52626a', marginBottom: 6 },
  tool: { alignItems: 'center' }, toolLabel: { color: '#ffffffe6', fontSize: 12, lineHeight: 17, fontWeight: '400', textShadowColor: '#0005', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 2 },
  pause: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, alignItems: 'center', justifyContent: 'center' },
  boostDrop: { position: 'absolute', bottom: 8, left: '22%', right: '22%', minHeight: 68, borderRadius: 18, backgroundColor: '#ffffff1a', alignItems: 'center', justifyContent: 'center', gap: 5 }, boostDropArmed: { backgroundColor: '#ffffff40', borderWidth: 1, borderColor: '#ffffff80' },
  boostBadge: { position: 'absolute', alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 12, paddingVertical: 5, paddingHorizontal: 9, backgroundColor: '#0005', zIndex: 4 }, boostLabel: { color: '#ffffffc9', fontSize: 12 }, photo: { position: 'absolute', top: 70, right: 20, color: '#fff' },
  segments: { position: 'absolute', bottom: 7, left: 12, right: 12, flexDirection: 'row', gap: 4 }, segment: { height: 3, borderRadius: 2, backgroundColor: '#ffffff44', flex: 1 }, segmentActive: { backgroundColor: '#ffffffbb' },
  failure: { position: 'absolute', top: '37%', left: 35, right: 35, alignItems: 'center', gap: 18 }, error: { position: 'absolute', top: 65, alignSelf: 'center', backgroundColor: '#222d', zIndex: 8 }, heart: { position: 'absolute', top: '40%', alignSelf: 'center', zIndex: 6 },
  authorHeader: { height: 52, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 }, panelHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, queueItem: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 12, marginBottom: 3, borderRadius: 5 },
  fullscreenBtn: { position: 'absolute', alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 8, paddingHorizontal: 16, borderRadius: 20, backgroundColor: '#00000066' }, fullscreenText: { color: '#fff', fontSize: 13, fontWeight: '600' },
  fsRoot: { flex: 1, backgroundColor: '#000' }, fsClose: { position: 'absolute', width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 20, backgroundColor: '#00000066' },
  articleTagRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
  articleTagPill: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 4, backgroundColor: 'rgba(255,255,255,0.18)' },
  articleTagText: { color: '#fff', fontSize: 11, fontWeight: '600' },
  articleTimeText: { color: '#ffffffcc', fontSize: 12 },
});
