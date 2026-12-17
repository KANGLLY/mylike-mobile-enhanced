import Ionicons from '@expo/vector-icons/Ionicons';
import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, Vibration, View } from 'react-native';
import { GestureDetector, useCompetingGestures, usePanGesture, useTapGesture } from 'react-native-gesture-handler';
import { scheduleOnRN } from 'react-native-worklets';
import type { CommentButtonSide } from './model';
import type { PagerGesture } from './player-types';
import { IconButton } from './ui';

const HOLD_MS = 3000;

export function CommentButton({
  side,
  label,
  longPressSwitchEnabled,
  native,
  onPress,
  onSwitchSide,
}: {
  side: CommentButtonSide;
  label: string;
  longPressSwitchEnabled: boolean;
  native?: PagerGesture;
  onPress: () => void;
  onSwitchSide: () => void;
}) {
  const [popout, setPopout] = useState(false);
  const [armed, setArmed] = useState(false);

  const popoutRef = useRef(false);
  const armedRef = useRef(false);
  const sideRef = useRef(side); sideRef.current = side;
  const onPressRef = useRef(onPress); onPressRef.current = onPress;
  const onSwitchRef = useRef(onSwitchSide); onSwitchRef.current = onSwitchSide;

  const reset = useCallback(() => {
    popoutRef.current = false;
    armedRef.current = false;
    setPopout(false);
    setArmed(false);
  }, []);

  useEffect(() => reset, [reset, side, longPressSwitchEnabled]);

  const handleTap = useCallback(() => {
    if (popoutRef.current) return;
    onPressRef.current();
  }, []);

  const handleLongActivate = useCallback(() => {
    popoutRef.current = true;
    armedRef.current = false;
    setPopout(true);
    setArmed(false);
    try { Vibration.vibrate(25); } catch { /* ignore */ }
  }, []);

  const handleLongMove = useCallback((dx: number, dy: number) => {
    if (!popoutRef.current) return;
    const hit = sideRef.current === 'left'
      ? dx >= 32 && dx <= 175 && Math.abs(dy) <= 72
      : dx <= -32 && dx >= -175 && Math.abs(dy) <= 72;
    if (hit !== armedRef.current) {
      armedRef.current = hit;
      setArmed(hit);
      if (hit) {
        try { Vibration.vibrate(15); } catch { /* ignore */ }
      }
    }
  }, []);

  const handleLongEnd = useCallback((canceled: boolean) => {
    const shouldSwitch = !canceled && popoutRef.current && armedRef.current;
    reset();
    if (shouldSwitch) onSwitchRef.current();
  }, [reset]);

  const tap = useTapGesture({
    maxDuration: 500,
    maxDistance: 14,
    block: native,
    onActivate: () => {
      'worklet';
      scheduleOnRN(handleTap);
    },
  });

  const longPan = usePanGesture({
    enabled: longPressSwitchEnabled,
    activateAfterLongPress: HOLD_MS,
    maxPointers: 1,
    block: native,
    onActivate: () => {
      'worklet';
      scheduleOnRN(handleLongActivate);
    },
    onUpdate: event => {
      'worklet';
      scheduleOnRN(handleLongMove, event.translationX, event.translationY);
    },
    onDeactivate: event => {
      'worklet';
      scheduleOnRN(handleLongEnd, Boolean(event.canceled));
    },
    onFinalize: () => {
      'worklet';
      scheduleOnRN(reset);
    },
  });

  const gesture = useCompetingGestures(longPan, tap);

  if (!longPressSwitchEnabled) {
    return (
      <View style={styles.tool}>
        <IconButton name="chatbubble-ellipses" label="查看评论" size={33} onPress={onPress} />
        <Text style={styles.toolLabel}>{label}</Text>
      </View>
    );
  }

  const targetSideText = side === 'left' ? '右侧' : '左侧';

  return (
    <View style={styles.anchor}>
      {popout && (
        <View
          pointerEvents="none"
          style={[
            styles.popout,
            side === 'left' ? styles.popoutRight : styles.popoutLeft,
            armed && styles.popoutArmed,
          ]}
        >
          <Ionicons name="swap-horizontal" size={16} color="#f2f2f5" />
          <Text numberOfLines={1} style={styles.popoutText}>{armed ? `松手移至${targetSideText}` : `移至${targetSideText}`}</Text>
        </View>
      )}
      <GestureDetector gesture={gesture}>
        <View accessibilityRole="button" accessibilityLabel="查看评论，长按 3 秒可滑移切换左右位置" style={styles.tool}>
          <View style={styles.iconBox}>
            <Ionicons name="chatbubble-ellipses" size={33} color="#fff" />
          </View>
          <Text style={styles.toolLabel}>{label}</Text>
        </View>
      </GestureDetector>
    </View>
  );
}

const styles = StyleSheet.create({
  anchor: { alignItems: 'center', justifyContent: 'center', overflow: 'visible' },
  tool: { alignItems: 'center' },
  iconBox: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  toolLabel: { color: '#ffffffe6', fontSize: 12, lineHeight: 17, fontWeight: '400', textShadowColor: '#0005', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 2 },
  popout: {
    position: 'absolute',
    top: 4,
    width: 112,
    height: 38,
    paddingHorizontal: 10,
    borderRadius: 19,
    backgroundColor: '#26262be6',
    borderWidth: 1,
    borderColor: '#ffffff24',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    zIndex: 20,
    elevation: 8,
  },
  popoutRight: { left: 54 },
  popoutLeft: { right: 54 },
  popoutArmed: { backgroundColor: '#3f3f48f5', borderColor: '#ffffff5c', transform: [{ scale: 1.04 }] },
  popoutText: { color: '#f2f2f5', fontSize: 12.5, fontWeight: '600' },
});
