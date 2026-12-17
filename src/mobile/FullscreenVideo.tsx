import Ionicons from '@expo/vector-icons/Ionicons';
import { useEventListener } from 'expo';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { mediaHeaders } from '../douyin';
import { DanmakuOverlay } from './Danmaku';

export function FullscreenVideo({
  workId,
  uri,
  startSeconds,
  initialDuration = 0,
  rate,
  danmaku,
  danmakuOpacity,
  danmakuFontSize,
  danmakuSpeed,
  danmakuLines,
  timeGetterRef,
  onClose,
}: {
  workId: string;
  uri: string;
  startSeconds: number;
  initialDuration?: number;
  rate: number;
  danmaku: boolean;
  danmakuOpacity: number;
  danmakuFontSize: number;
  danmakuSpeed: number;
  danmakuLines: number;
  timeGetterRef?: MutableRefObject<(() => number) | null>;
  onClose: (finalSeconds: number) => void;
}) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [paused, setPaused] = useState(false);
  const [boosting, setBoosting] = useState(false);
  const [seconds, setSeconds] = useState(Math.max(0, startSeconds));
  const [duration, setDuration] = useState(Math.max(0, initialDuration));
  const [seekSeq, setSeekSeq] = useState(0);

  const latestSecondsRef = useRef(Math.max(0, startSeconds));
  const soughtInitialRef = useRef(startSeconds <= 0.05);
  const longPressedRef = useRef(false);

  const source = { uri, headers: mediaHeaders };
  const player = useVideoPlayer(source, value => {
    value.loop = true;
    value.muted = false;
    value.preservesPitch = true;
    value.timeUpdateEventInterval = 0.25;
    value.bufferOptions = { preferredForwardBufferDuration: 3, waitsToMinimizeStalling: false, minBufferForPlayback: 0.25 };
  });

  const applyInitialSeek = useCallback(() => {
    if (soughtInitialRef.current || startSeconds <= 0.05) return;
    try {
      const limit = Number.isFinite(player.duration) && player.duration > 0 ? Math.max(0, player.duration - 0.1) : startSeconds;
      const target = Math.max(0, Math.min(limit, startSeconds));
      player.currentTime = target;
      latestSecondsRef.current = target;
      setSeconds(target);
      setSeekSeq(v => v + 1);
      soughtInitialRef.current = true;
    } catch {
      /* Will retry on readyToPlay. */
    }
  }, [player, startSeconds]);

  useEffect(() => {
    applyInitialSeek();
    try { player.playbackRate = rate; } catch { /* ignore unsupported rate values */ }
    try { player.muted = false; } catch { /* ignore */ }
    player.play();
  }, [player, rate, applyInitialSeek]);

  useEventListener(player, 'statusChange', ({ status }) => {
    if (status === 'readyToPlay') {
      if (Number.isFinite(player.duration) && player.duration > 0) setDuration(player.duration);
      if (!soughtInitialRef.current) {
        applyInitialSeek();
      } else if (startSeconds > 0.3 && Math.abs(player.currentTime - startSeconds) > 0.45 && latestSecondsRef.current <= startSeconds + 0.1) {
        soughtInitialRef.current = false;
        applyInitialSeek();
      }
      if (!paused) {
        try { player.muted = false; player.play(); } catch { /* ignore */ }
      }
    }
  });

  useEventListener(player, 'timeUpdate', payload => {
    const t = payload.currentTime;
    if (Number.isFinite(t) && t >= 0) {
      latestSecondsRef.current = t;
      setSeconds(t);
    }
    if (Number.isFinite(player.duration) && player.duration > 0) {
      setDuration(prev => (prev > 0 ? prev : player.duration));
    }
  });

  const readCurrentSeconds = useCallback(() => {
    try {
      const live = player.currentTime;
      if (Number.isFinite(live) && live >= 0 && (live > 0 || latestSecondsRef.current <= 0.25)) {
        return live;
      }
    } catch { /* ignore */ }
    return latestSecondsRef.current;
  }, [player]);

  useEffect(() => {
    if (!timeGetterRef) return;
    timeGetterRef.current = readCurrentSeconds;
    return () => {
      if (timeGetterRef.current === readCurrentSeconds) timeGetterRef.current = null;
    };
  }, [timeGetterRef, readCurrentSeconds]);

  const handleClose = useCallback(() => {
    const finalTime = readCurrentSeconds();
    try { player.pause(); } catch { /* ignore */ }
    onClose(finalTime);
  }, [player, readCurrentSeconds, onClose]);

  const togglePause = useCallback(() => {
    if (longPressedRef.current) {
      longPressedRef.current = false;
      return;
    }
    setPaused(prev => {
      const next = !prev;
      try {
        if (next) player.pause();
        else { player.muted = false; player.play(); }
      } catch { /* ignore */ }
      return next;
    });
  }, [player]);

  const startBoost = () => {
    longPressedRef.current = true;
    setBoosting(true);
    try { player.playbackRate = 2; } catch { /* ignore */ }
  };

  const endBoost = () => {
    setBoosting(false);
    try { player.playbackRate = rate; } catch { /* ignore */ }
  };

  const danmakuTop = Math.max(10, insets.top + 8);
  const danmakuHeight = Math.max(60, Math.round(height * 0.55));

  return (
    <View style={styles.root}>
      <VideoView player={player} nativeControls={false} contentFit="contain" surfaceType="textureView" pointerEvents="none" style={StyleSheet.absoluteFill} />
      {danmaku && (
        <DanmakuOverlay
          workId={workId}
          seconds={seconds}
          durationMs={Math.round((duration > 0 ? duration : initialDuration) * 1000)}
          playing={!paused}
          playbackRate={boosting ? 2 : rate}
          seekKey={seekSeq}
          width={width}
          height={danmakuHeight}
          top={danmakuTop}
          opacity={danmakuOpacity}
          fontSize={danmakuFontSize}
          speed={danmakuSpeed}
          lines={danmakuLines}
        />
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="轻点暂停或继续，长按二倍速"
        delayLongPress={180}
        onLongPress={startBoost}
        onPressOut={endBoost}
        onPress={togglePause}
        style={StyleSheet.absoluteFill}
      />
      {paused && (
        <View pointerEvents="none" style={styles.pauseOverlay}>
          <Ionicons name="play" size={64} color="#ffffffbb" />
        </View>
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="退出全屏"
        onPress={handleClose}
        style={[styles.closeBtn, { top: Math.max(10, insets.top + 8), right: Math.max(12, insets.right + 8) }]}
      >
        <Ionicons name="close" size={26} color="#fff" />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  pauseOverlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  closeBtn: { position: 'absolute', width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 20, backgroundColor: '#00000066', zIndex: 10 },
});
