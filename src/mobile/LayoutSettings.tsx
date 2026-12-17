import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Modal, PanResponder, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { defaultPreferences, type Preferences } from './model';

export type LayoutMode = 'home' | 'detail';

function valueAt(x: number, width: number, min: number, max: number, step: number): number {
  const ratio = Math.max(0, Math.min(1, x / Math.max(1, width)));
  const raw = min + ratio * (max - min);
  const snapped = Math.round(raw / step) * step;
  return Math.round(Math.max(min, Math.min(max, snapped)));
}

function Slider({ min, max, step, value, onChange }: { min: number; max: number; step: number; value: number; onChange: (value: number) => void }) {
  const [width, setWidth] = useState(0);
  const widthRef = useRef(0); widthRef.current = width;
  const changeRef = useRef(onChange); changeRef.current = onChange;
  const valueRef = useRef(value); valueRef.current = value;
  const grantPxRef = useRef(0);
  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: event => {
      const px = event.nativeEvent.locationX;
      grantPxRef.current = px;
      const next = valueAt(px, widthRef.current, min, max, step);
      if (next !== valueRef.current) changeRef.current(next);
    },
    onPanResponderMove: (_event, gestureState) => {
      const next = valueAt(grantPxRef.current + gestureState.dx, widthRef.current, min, max, step);
      if (next !== valueRef.current) changeRef.current(next);
    },
  }), [min, max, step]);
  const ratio = Math.max(0, Math.min(1, (value - min) / Math.max(1, max - min)));
  return (
    <View style={styles.track} onLayout={event => setWidth(event.nativeEvent.layout.width)} {...responder.panHandlers}>
      <View pointerEvents="none" style={[styles.fill, { width: `${Math.round(ratio * 100)}%` }]} />
      <View pointerEvents="none" style={[styles.thumb, { left: `${Math.round(ratio * 100)}%` }]} />
    </View>
  );
}

function Line({ label, sublabel, valueText, children }: { label: string; sublabel?: string; valueText: string; children: ReactNode }) {
  return (
    <View style={styles.line}>
      <View style={styles.labelWrap}>
        <Text style={styles.label}>{label}</Text>
        {Boolean(sublabel) && <Text style={styles.sublabel}>{sublabel}</Text>}
      </View>
      <View style={styles.sliderWrap}>{children}</View>
      <Text style={styles.value}>{valueText}</Text>
    </View>
  );
}

const formatOffset = (value: number) => (value > 0 ? `+${value}` : `${value}`);

/**
 * 播放界面底部元素高度、进度条触控区与评论键位置调节浮层。
 */
export function LayoutSettings({ visible, initialMode = 'home', onClose, preferences, onChange }: {
  visible: boolean; initialMode?: LayoutMode; onClose: () => void; preferences: Preferences; onChange: (patch: Partial<Preferences>) => void;
}) {
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const [mode, setMode] = useState<LayoutMode>(initialMode);
  useEffect(() => { if (visible) setMode(initialMode); }, [visible, initialMode]);

  const isDetail = mode === 'detail';
  const seekValue = isDetail ? preferences.detailSeekOffset : preferences.seekOffset;
  const captionValue = isDetail ? preferences.detailCaptionOffset : preferences.captionOffset;
  const toolbarValue = isDetail ? preferences.detailToolbarOffset : preferences.toolbarOffset;
  const commentValue = isDetail ? preferences.detailCommentOffset : preferences.commentOffset;
  const commentOnLeft = preferences.commentButtonSide === 'left';

  const resetCurrent = () => {
    if (isDetail) {
      onChange({
        detailSeekOffset: defaultPreferences.detailSeekOffset,
        detailCaptionOffset: defaultPreferences.detailCaptionOffset,
        detailToolbarOffset: defaultPreferences.detailToolbarOffset,
        detailCommentOffset: defaultPreferences.detailCommentOffset,
        seekHitExpand: defaultPreferences.seekHitExpand,
        commentButtonSide: defaultPreferences.commentButtonSide,
        commentLongPressSwitch: defaultPreferences.commentLongPressSwitch,
      });
    } else {
      onChange({
        seekOffset: defaultPreferences.seekOffset,
        captionOffset: defaultPreferences.captionOffset,
        toolbarOffset: defaultPreferences.toolbarOffset,
        commentOffset: defaultPreferences.commentOffset,
        seekHitExpand: defaultPreferences.seekHitExpand,
        commentButtonSide: defaultPreferences.commentButtonSide,
        commentLongPressSwitch: defaultPreferences.commentLongPressSwitch,
      });
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} />
      <View style={[styles.sheet, { top: Math.max(16, insets.top + 10), maxHeight: Math.round(windowHeight * 0.56) }]}>
        <View style={styles.head}>
          <Text style={styles.title}>界面高度与按键布局</Text>
          <Pressable hitSlop={10} onPress={resetCurrent}><Text style={styles.reset}>恢复默认</Text></Pressable>
        </View>
        <View style={styles.tabs}>
          <Pressable style={[styles.tab, !isDetail && styles.tabActive]} onPress={() => setMode('home')}>
            <Text style={[styles.tabText, !isDetail && styles.tabTextActive]}>首页（有底栏）</Text>
          </Pressable>
          <Pressable style={[styles.tab, isDetail && styles.tabActive]} onPress={() => setMode('detail')}>
            <Text style={[styles.tabText, isDetail && styles.tabTextActive]}>喜欢/收藏（无底栏）</Text>
          </Pressable>
        </View>
        <ScrollView showsVerticalScrollIndicator={false} style={styles.scroll}>
          <View style={styles.card}>
            <Line label="进度条高度" valueText={formatOffset(seekValue)}>
              <Slider min={-20} max={120} step={2} value={seekValue} onChange={value => onChange(isDetail ? { detailSeekOffset: value } : { seekOffset: value })} />
            </Line>
            <Line label="进度条触控区" sublabel="红框预览热区" valueText={preferences.seekHitExpand ? `+${preferences.seekHitExpand}` : '默认'}>
              <Slider min={0} max={80} step={4} value={preferences.seekHitExpand} onChange={value => onChange({ seekHitExpand: value })} />
            </Line>
            <Line label="文案高度" valueText={formatOffset(captionValue)}>
              <Slider min={-20} max={120} step={2} value={captionValue} onChange={value => onChange(isDetail ? { detailCaptionOffset: value } : { captionOffset: value })} />
            </Line>
            <Line label="点赞列高度" valueText={formatOffset(toolbarValue)}>
              <Slider min={-20} max={120} step={2} value={toolbarValue} onChange={value => onChange(isDetail ? { detailToolbarOffset: value } : { toolbarOffset: value })} />
            </Line>
            <Line label="评论键高度" sublabel={commentOnLeft ? '独立调节' : '切至左侧生效'} valueText={formatOffset(commentValue)}>
              <Slider min={-80} max={240} step={2} value={commentValue} onChange={value => onChange(isDetail ? { detailCommentOffset: value } : { commentOffset: value })} />
            </Line>
            <View style={styles.divider} />
            <View style={styles.sideRow}>
              <Text style={styles.sideLabel}>评论按键位置</Text>
              <View style={styles.sideGroup}>
                {([['left', '左侧'], ['right', '右侧']] as const).map(([side, text]) => {
                  const active = preferences.commentButtonSide === side;
                  return (
                    <Pressable
                      key={side}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: active }}
                      onPress={() => onChange({ commentButtonSide: side })}
                      style={[styles.sideBtn, active && styles.sideBtnActive]}
                    >
                      <Text style={[styles.sideBtnText, active && styles.sideBtnTextActive]}>{text}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
            <View style={styles.divider} />
            <Pressable
              accessibilityRole="switch"
              accessibilityState={{ checked: preferences.commentLongPressSwitch }}
              onPress={() => onChange({ commentLongPressSwitch: !preferences.commentLongPressSwitch })}
              style={styles.sideRow}
            >
              <View style={styles.switchInfo}>
                <Text style={styles.sideLabel}>评论键长按 3 秒滑移切边</Text>
                <Text style={styles.sublabel}>长按弹出切边小键，滑过去松手换边</Text>
              </View>
              <View style={[styles.toggleTrack, preferences.commentLongPressSwitch && styles.toggleTrackOn]}>
                <View style={[styles.toggleThumb, preferences.commentLongPressSwitch && styles.toggleThumbOn]} />
              </View>
            </Pressable>
          </View>
        </ScrollView>
        <Pressable style={styles.done} onPress={onClose}><Text style={styles.doneText}>完成</Text></Pressable>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: '#00000028' },
  sheet: { position: 'absolute', left: 14, right: 14, backgroundColor: '#16181fe6', borderRadius: 16, paddingHorizontal: 14, paddingTop: 12, paddingBottom: 12, borderWidth: StyleSheet.hairlineWidth, borderColor: '#ffffff1c' },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  title: { color: '#f2f2f5', fontSize: 16, fontWeight: '600' },
  reset: { color: '#9a9aa5', fontSize: 13 },
  tabs: { flexDirection: 'row', gap: 8, marginBottom: 8 },
  tab: { flex: 1, height: 34, borderRadius: 8, backgroundColor: '#22242f', alignItems: 'center', justifyContent: 'center' },
  tabActive: { backgroundColor: '#fc2f56' },
  tabText: { color: '#b9bcc7', fontSize: 13, fontWeight: '500' },
  tabTextActive: { color: '#ffffff', fontWeight: '600' },
  scroll: { flexGrow: 0, marginBottom: 8 },
  card: { backgroundColor: '#22242fd9', borderRadius: 12, paddingHorizontal: 12, paddingVertical: 2 },
  line: { flexDirection: 'row', alignItems: 'center', minHeight: 44 },
  labelWrap: { width: 88, gap: 1 },
  label: { color: '#f2f2f5', fontSize: 13.5 },
  sublabel: { color: '#8d909e', fontSize: 10.5 },
  sliderWrap: { flex: 1, height: 32, justifyContent: 'center', marginHorizontal: 6 },
  value: { color: '#b9bcc7', fontSize: 12.5, width: 42, textAlign: 'right', fontVariant: ['tabular-nums'] },
  track: { height: 32, justifyContent: 'center' },
  fill: { position: 'absolute', left: 0, height: 4, borderRadius: 2, backgroundColor: '#fc2f56', alignSelf: 'center' },
  thumb: { position: 'absolute', width: 18, height: 18, borderRadius: 9, backgroundColor: '#ffffff', marginLeft: -9, top: 7 },
  done: { height: 38, borderRadius: 10, backgroundColor: '#2c2f3d', alignItems: 'center', justifyContent: 'center' },
  doneText: { color: '#f2f2f5', fontSize: 15, fontWeight: '600' },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: '#ffffff14', marginVertical: 2 },
  sideRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 46, gap: 10, paddingVertical: 4 },
  sideLabel: { color: '#f2f2f5', fontSize: 13.5 },
  switchInfo: { flex: 1, gap: 2 },
  sideGroup: { flexDirection: 'row', gap: 6, backgroundColor: '#181a24', borderRadius: 8, padding: 3 },
  sideBtn: { minWidth: 60, height: 28, borderRadius: 6, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10 },
  sideBtnActive: { backgroundColor: '#fc2f56' },
  sideBtnText: { color: '#b9bcc7', fontSize: 12.5, fontWeight: '500' },
  sideBtnTextActive: { color: '#ffffff', fontWeight: '600' },
  toggleTrack: { width: 42, height: 24, borderRadius: 12, backgroundColor: '#494952', padding: 2, justifyContent: 'center' },
  toggleTrackOn: { backgroundColor: '#fc2f56' },
  toggleThumb: { width: 20, height: 20, borderRadius: 10, backgroundColor: '#ffffff' },
  toggleThumbOn: { alignSelf: 'flex-end' },
});
