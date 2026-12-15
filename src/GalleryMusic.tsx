import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { AppState } from 'react-native';
import { mediaHeaders } from './douyin';

type MusicProps = {
  enabled: boolean;
  stopMusic: RefObject<(() => void) | null>;
};

function appIsForeground() {
  return AppState.currentState !== 'background' && AppState.currentState !== 'inactive';
}

export function GalleryMusic({ candidates, enabled, stopMusic, onUnavailable }: MusicProps & {
  candidates: string[];
  onUnavailable: () => void;
}) {
  const [index, setIndex] = useState(0);
  const candidatesKey = candidates.join('\n');

  useEffect(() => {
    setIndex(0);
  }, [candidatesKey]);

  // Allow another clean pass if playback is re-enabled after all candidates timed out once.
  useEffect(() => {
    if (enabled && candidates.length > 0 && index >= candidates.length) {
      setIndex(0);
    }
  }, [enabled, candidates.length, index]);

  const uri = candidates[index];
  if (!uri) return null;
  return <Track key={`${index}:${uri}`} uri={uri} enabled={enabled} stopMusic={stopMusic} onFailure={() => {
    if (index === candidates.length - 1) onUnavailable();
    setIndex((current) => current === index ? current + 1 : current);
  }} />;
}

function Track({ uri, enabled, stopMusic, onFailure }: MusicProps & { uri: string; onFailure: () => void }) {
  const source = useMemo(() => ({ uri, headers: mediaHeaders }), [uri]);
  const player = useAudioPlayer(source);
  const status = useAudioPlayerStatus(player);
  const [foreground, setForeground] = useState(appIsForeground);
  const wanted = useRef(false);
  const failure = useRef(onFailure);
  failure.current = onFailure;
  const started = status.playing || status.currentTime > 0;
  const shouldPlay = enabled && foreground;

  useLayoutEffect(() => {
    const stop = () => {
      wanted.current = false;
      player.pause();
    };
    stopMusic.current = stop;
    return () => {
      wanted.current = false;
      player.pause();
      if (stopMusic.current === stop) stopMusic.current = null;
    };
  }, [player, stopMusic]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      const next = state === 'active';
      if (!next) {
        wanted.current = false;
        player.pause();
      }
      setForeground(next);
    });
    return () => subscription.remove();
  }, [player]);

  const playAudio = () => {
    player.loop = true;
    player.muted = false;
    return setAudioModeAsync({
      playsInSilentMode: true,
      shouldPlayInBackground: false,
      interruptionMode: 'mixWithOthers',
    }).then(() => {
      if (wanted.current) player.play();
    });
  };

  useEffect(() => {
    wanted.current = shouldPlay && appIsForeground();
    if (!wanted.current) {
      player.pause();
      return;
    }
    let active = true;
    void playAudio().catch(() => {
      if (active && wanted.current) failure.current();
    });
    return () => { active = false; };
  }, [shouldPlay, player]);

  // Recover from Android audio focus handoff races (e.g. previous Video tearing down
  // right after mount, or player loading asynchronously before initial play() settled).
  useEffect(() => {
    if (!shouldPlay || status.error || status.playing) return;
    let active = true;
    const nudge = () => {
      if (!active || !wanted.current || !appIsForeground()) return;
      void playAudio().catch(() => {});
    };
    const timers: ReturnType<typeof setTimeout>[] = [];
    if (status.isLoaded) nudge();
    timers.push(setTimeout(nudge, 300), setTimeout(nudge, 950), setTimeout(nudge, 2400));
    return () => {
      active = false;
      for (const timer of timers) clearTimeout(timer);
    };
  }, [shouldPlay, player, status.isLoaded, status.playing, status.error]);

  useEffect(() => {
    if (!shouldPlay) return;
    function next() {
      if (!wanted.current) return;
      wanted.current = false;
      player.pause();
      failure.current();
    }
    if (status.error) {
      next();
      return;
    }
    if (started) return;
    const timeout = setTimeout(next, 12_000);
    return () => clearTimeout(timeout);
  }, [shouldPlay, player, started, status.error]);

  return null;
}
