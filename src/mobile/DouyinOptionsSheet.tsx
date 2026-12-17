import Ionicons from '@expo/vector-icons/Ionicons';
import { useCallback, useEffect, useState, type ComponentProps, type ReactNode } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { GestureDetector, GestureHandlerRootView, usePanGesture } from 'react-native-gesture-handler';
import Animated, { cancelAnimation, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { useMobile } from './context';
import { rates, type Preferences, type Source } from './model';

type IconName = ComponentProps<typeof Ionicons>['name'];

function formatSpeed(rate: number) {
  return Number.isInteger(rate) ? `${rate}.0` : String(rate);
}

function TogglePill({ value }: { value: boolean }) {
  return (
    <View style={[styles.toggleTrack, value && styles.toggleTrackOn]}>
      <View style={[styles.toggleThumb, value && styles.toggleThumbOn]} />
    </View>
  );
}

function OptionRow({
  icon,
  label,
  valueText,
  chevron = false,
  toggle,
  busy = false,
  disabled = false,
  onPress,
}: {
  icon: IconName;
  label: string;
  valueText?: string;
  chevron?: boolean;
  toggle?: boolean;
  busy?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole={toggle !== undefined ? 'switch' : 'button'}
      accessibilityState={toggle !== undefined ? { checked: toggle, disabled } : { disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed, disabled && styles.rowDisabled]}
    >
      <View style={styles.rowIcon}>
        <Ionicons name={icon} size={20} color="#e8e8ee" />
      </View>
      <Text numberOfLines={1} style={styles.rowLabel}>{label}</Text>
      <View style={styles.rowRight}>
        {busy ? (
          <ActivityIndicator size="small" color="#b2b2bc" />
        ) : toggle !== undefined ? (
          <TogglePill value={toggle} />
        ) : (
          <>
            {Boolean(valueText) && <Text numberOfLines={1} style={styles.rowValue}>{valueText}</Text>}
            {chevron && <Ionicons name="chevron-forward" size={16} color="#767680" />}
          </>
        )}
      </View>
    </Pressable>
  );
}

function Card({ children }: { children: ReactNode }) {
  return <View style={styles.card}>{children}</View>;
}

function Divider() {
  return <View style={styles.divider} />;
}

export function DouyinOptionsSheet({
  visible,
  workId,
  actionDateSource,
  preferences,
  isDetail,
  hasRangeFilter,
  rangeSummary,
  queueCount,
  canFullscreen,
  canSaveVideo,
  canSaveImages,
  canSaveAudio,
  saving,
  onClose,
  onSelectRate,
  onToggleClear,
  onToggleAuto,
  onOpenFullscreen,
  onSave,
  onOpenRange,
  onOpenDanmaku,
  onOpenLayout,
  onOpenQueue,
  onReshuffle,
  onRetry,
}: {
  visible: boolean;
  workId: string;
  actionDateSource: Source;
  preferences: Preferences;
  isDetail: boolean;
  hasRangeFilter: boolean;
  rangeSummary: string;
  queueCount: number;
  canFullscreen: boolean;
  canSaveVideo: boolean;
  canSaveImages: boolean;
  canSaveAudio: boolean;
  saving: boolean;
  onClose: () => void;
  onSelectRate: (rate: number) => void;
  onToggleClear: () => void;
  onToggleAuto: () => void;
  onOpenFullscreen: () => void;
  onSave: (kind: 'video' | 'images' | 'audio') => void;
  onOpenRange: () => void;
  onOpenDanmaku: () => void;
  onOpenLayout: () => void;
  onOpenQueue: () => void;
  onReshuffle: () => void;
  onRetry: () => void;
}) {
  const { store } = useMobile();
  const { height } = useWindowDimensions();
  const offset = useSharedValue(height);
  const closing = useSharedValue(false);
  const [actionDateLabel, setActionDateLabel] = useState('');

  useEffect(() => {
    if (visible) {
      closing.value = false;
      offset.value = height;
      offset.value = withTiming(0, { duration: 210 });
    }
    return () => cancelAnimation(offset);
  }, [visible, height, offset, closing]);

  useEffect(() => {
    setActionDateLabel('');
    if (!visible || !workId || actionDateSource === 'all') return;
    let live = true;
    const name = actionDateSource === 'likes' ? '点赞' : '收藏';
    const format = (t: number, withTime = false) => new Date(t + 8 * 3600000).toISOString().slice(0, withTime ? 16 : 10).replace('T', ' ');
    void store.actionDate(workId, actionDateSource).then(row => {
      if (!live) return;
      if (row?.local && row.acted) setActionDateLabel(`本机${name} · ${format(row.acted, true)}（北京时间）`);
      else if (row && !row.local && row.earliest && row.latest) {
        const start = format(row.earliest);
        const end = format(row.latest);
        setActionDateLabel(`${name}日期（估算） · ${start === end ? start : `${start} 至 ${end}`}`);
      } else {
        setActionDateLabel(`${name}日期未知 · 仅有列表顺序`);
      }
    }).catch(() => {});
    return () => { live = false; };
  }, [visible, workId, actionDateSource, store]);

  const close = useCallback(() => {
    if (closing.value) return;
    closing.value = true;
    offset.value = withTiming(height, { duration: 180 }, done => {
      if (done) scheduleOnRN(onClose);
    });
  }, [height, offset, closing, onClose]);

  const pan = usePanGesture({
    activeOffsetY: [-12, 12],
    failOffsetX: [-18, 18],
    onUpdate: event => {
      'worklet';
      if (!closing.value) offset.value = Math.max(0, event.translationY);
    },
    onDeactivate: event => {
      'worklet';
      if (!event.canceled && event.translationY > 0 && (event.translationY > 80 || event.velocityY > 850)) {
        scheduleOnRN(close);
      } else if (!closing.value) {
        offset.value = withTiming(0, { duration: 180 });
      }
    },
  });

  const sheetStyle = useAnimatedStyle(() => ({ transform: [{ translateY: offset.value }] }));

  return (
    <Modal transparent visible={visible} animationType="none" statusBarTranslucent onRequestClose={close}>
      <GestureHandlerRootView style={styles.overlay}>
        <Pressable accessibilityLabel="关闭播放选项" style={StyleSheet.absoluteFill} onPress={close} />
        <Animated.View accessibilityViewIsModal style={[styles.sheet, { maxHeight: height * 0.78 }, sheetStyle]}>
          <SafeAreaView edges={['bottom']} style={styles.safe}>
            <GestureDetector gesture={pan}>
              <View style={styles.gripWrap}>
                <View style={styles.grip} />
              </View>
            </GestureDetector>

            <ScrollView
              showsVerticalScrollIndicator={false}
              contentContainerStyle={styles.scrollContent}
              style={{ maxHeight: height * 0.7 }}
            >
              <Card>
                <View style={styles.speedRow}>
                  <View style={styles.rowIcon}>
                    <Ionicons name="speedometer-outline" size={20} color="#e8e8ee" />
                  </View>
                  <Text style={styles.speedTitle}>倍速</Text>
                  <View style={styles.speedList}>
                    {rates.map(rate => {
                      const active = preferences.rate === rate;
                      return (
                        <Pressable
                          key={rate}
                          accessibilityRole="radio"
                          accessibilityLabel={`倍速 ${formatSpeed(rate)}`}
                          accessibilityState={{ selected: active }}
                          onPress={() => onSelectRate(rate)}
                          style={({ pressed }) => [styles.speedItem, pressed && styles.rowPressed]}
                        >
                          <Text style={[styles.speedText, active && styles.speedTextActive]}>
                            {formatSpeed(rate)}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>

                <Divider />
                <OptionRow
                  icon="scan-outline"
                  label="清屏播放"
                  toggle={preferences.clear}
                  onPress={onToggleClear}
                />

                {canFullscreen && (
                  <>
                    <Divider />
                    <OptionRow
                      icon="phone-landscape-outline"
                      label="横屏全屏播放"
                      chevron
                      onPress={onOpenFullscreen}
                    />
                  </>
                )}

                {canSaveVideo && (
                  <>
                    <Divider />
                    <OptionRow
                      icon="download-outline"
                      label={saving ? '正在保存视频…' : '保存至相册'}
                      busy={saving}
                      disabled={saving}
                      onPress={() => onSave('video')}
                    />
                  </>
                )}

                {canSaveImages && (
                  <>
                    <Divider />
                    <OptionRow
                      icon="download-outline"
                      label={saving ? '正在保存图片…' : '保存图片至相册'}
                      busy={saving}
                      disabled={saving}
                      onPress={() => onSave('images')}
                    />
                  </>
                )}

                {canSaveAudio && (
                  <>
                    <Divider />
                    <OptionRow
                      icon="musical-notes-outline"
                      label={saving ? '正在保存音频…' : '保存音频'}
                      busy={saving}
                      disabled={saving}
                      onPress={() => onSave('audio')}
                    />
                  </>
                )}
              </Card>

              <Card>
                <OptionRow
                  icon="albums-outline"
                  label="自动连播"
                  toggle={preferences.auto}
                  onPress={onToggleAuto}
                />
                {!isDetail && (
                  <>
                    <Divider />
                    <OptionRow
                      icon="calendar-outline"
                      label="轮播范围"
                      valueText={hasRangeFilter ? rangeSummary : '不限'}
                      chevron
                      onPress={onOpenRange}
                    />
                  </>
                )}
                <Divider />
                <OptionRow
                  icon="chatbox-ellipses-outline"
                  label="弹幕设置"
                  valueText={preferences.danmaku ? '已开启' : '不开启'}
                  chevron
                  onPress={onOpenDanmaku}
                />
                <Divider />
                <OptionRow
                  icon="options-outline"
                  label="界面高度与按键位置"
                  valueText={preferences.commentButtonSide === 'left' ? '评论在左' : '默认'}
                  chevron
                  onPress={onOpenLayout}
                />
              </Card>

              <Card>
                <OptionRow
                  icon="list-outline"
                  label="播放队列"
                  valueText={`${queueCount} 条`}
                  chevron
                  onPress={onOpenQueue}
                />
                <Divider />
                <OptionRow
                  icon="shuffle-outline"
                  label="重新打乱"
                  onPress={onReshuffle}
                />
                <Divider />
                <OptionRow
                  icon="refresh-outline"
                  label="重新取链"
                  onPress={onRetry}
                />
              </Card>

              {Boolean(actionDateLabel) && (
                <View style={styles.dateCard}>
                  <Ionicons name="time-outline" size={16} color="#9696a0" />
                  <Text style={styles.dateText}>{actionDateLabel}</Text>
                </View>
              )}

              <Text style={styles.footnote}>喜欢和收藏仅保存在本机，不会修改抖音账号。</Text>
            </ScrollView>
          </SafeAreaView>
        </Animated.View>
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: '#0000005c' },
  sheet: { backgroundColor: '#1b1b1e', borderTopLeftRadius: 18, borderTopRightRadius: 18, overflow: 'hidden' },
  safe: { flexShrink: 1 },
  gripWrap: { height: 24, alignItems: 'center', justifyContent: 'center' },
  grip: { width: 36, height: 4, borderRadius: 2, backgroundColor: '#484852' },
  scrollContent: { paddingHorizontal: 14, paddingBottom: 16, gap: 10 },
  card: { backgroundColor: '#26262b', borderRadius: 14, overflow: 'hidden' },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: '#ffffff0c', marginLeft: 50 },
  row: { minHeight: 52, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 12 },
  rowPressed: { backgroundColor: '#ffffff0a' },
  rowDisabled: { opacity: 0.5 },
  rowIcon: { width: 24, alignItems: 'center', justifyContent: 'center' },
  rowLabel: { flex: 1, color: '#f2f2f5', fontSize: 15, fontWeight: '500' },
  rowRight: { flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: '45%' },
  rowValue: { color: '#8e8e98', fontSize: 13.5 },
  speedRow: { minHeight: 54, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center' },
  speedTitle: { color: '#f2f2f5', fontSize: 15, fontWeight: '500', marginLeft: 12, marginRight: 10 },
  speedList: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  speedItem: { paddingVertical: 12, paddingHorizontal: 4, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  speedText: { color: '#90909a', fontSize: 14, fontWeight: '500', fontVariant: ['tabular-nums'] },
  speedTextActive: { color: '#fe2c55', fontWeight: '700' },
  toggleTrack: { width: 44, height: 26, borderRadius: 13, backgroundColor: '#494952', padding: 2, justifyContent: 'center' },
  toggleTrackOn: { backgroundColor: '#fe2c55' },
  toggleThumb: { width: 22, height: 22, borderRadius: 11, backgroundColor: '#ffffff' },
  toggleThumbOn: { alignSelf: 'flex-end' },
  dateCard: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 11, borderRadius: 12, backgroundColor: '#222227' },
  dateText: { flex: 1, color: '#b4b4bf', fontSize: 12.5, lineHeight: 18 },
  footnote: { color: '#787882', fontSize: 12, textAlign: 'center', paddingTop: 2 },
});
