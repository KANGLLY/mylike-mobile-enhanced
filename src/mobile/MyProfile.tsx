import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Alert, Image, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { AccountPicker } from './AccountPicker';
import { useMobile } from './context';
import { meColors as c } from './me-theme';
import type { Source } from './model';
import { NameEditor } from './NameEditor';
import { BioEditorModal, ProfileEditorModal } from './ProfileEditorModal';

export function MyProfile({
  totals,
  onSource,
  topInset = 0,
}: {
  totals: Record<Source, number>;
  onSource: (source: Source) => void;
  topInset?: number;
}) {
  const { nickname, rename, profile, updateProfile, pickProfileImage, clearProfileImage } = useMobile();
  const { width } = useWindowDimensions();
  const [editingName, setEditingName] = useState(false);
  const [editingBio, setEditingBio] = useState(false);
  const [editingProfile, setEditingProfile] = useState(false);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [bgFailed, setBgFailed] = useState(false);
  const [anchor, setAnchor] = useState<{ top: number; right: number } | null>(null);
  const button = useRef<ComponentRef<typeof View>>(null);

  useEffect(() => setAvatarFailed(false), [profile.avatarUri]);
  useEffect(() => setBgFailed(false), [profile.backgroundUri]);

  function onPressAvatar() {
    if (profile.avatarUri) {
      Alert.alert('个人头像', '选择要执行的操作', [
        { text: '取消', style: 'cancel' },
        { text: '更换头像', onPress: () => { void pickProfileImage('avatar'); } },
        { text: '恢复默认头像', style: 'destructive', onPress: () => { void clearProfileImage('avatar'); } },
      ]);
      return;
    }
    void pickProfileImage('avatar');
  }

  function onPressBackground() {
    if (profile.backgroundUri) {
      Alert.alert('主页背景', '选择要执行的操作', [
        { text: '取消', style: 'cancel' },
        { text: '更换背景图', onPress: () => { void pickProfileImage('background'); } },
        { text: '恢复默认背景', style: 'destructive', onPress: () => { void clearProfileImage('background'); } },
      ]);
      return;
    }
    void pickProfileImage('background');
  }

  const coverHeight = topInset + 96;

  return (
    <View style={styles.root}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={profile.backgroundUri ? '更换或恢复主页背景图' : '设置主页背景图'}
        onPress={onPressBackground}
        style={[styles.cover, { height: coverHeight }]}
      >
        {profile.backgroundUri && !bgFailed ? (
          <Image
            source={{ uri: profile.backgroundUri }}
            resizeMode="cover"
            style={StyleSheet.absoluteFill}
            onError={() => setBgFailed(true)}
          />
        ) : (
          <View style={styles.coverFallback}>
            <View style={styles.glowRose} />
            <View style={styles.glowBlue} />
          </View>
        )}
        <View pointerEvents="none" style={styles.coverBadge}>
          <Ionicons name="image-outline" size={12} color="#ffffffd9" />
          {!profile.backgroundUri && <Text style={styles.coverBadgeText}>更换背景</Text>}
        </View>
      </Pressable>

      <View style={styles.body}>
        <View style={styles.identity}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={profile.avatarUri ? '更换或恢复头像' : '设置头像'}
            onPress={onPressAvatar}
            style={({ pressed }) => [styles.avatarWrap, pressed && styles.pressed]}
          >
            {profile.avatarUri && !avatarFailed ? (
              <Image
                source={{ uri: profile.avatarUri }}
                resizeMode="cover"
                style={styles.avatarImage}
                onError={() => setAvatarFailed(true)}
              />
            ) : (
              <View style={styles.avatarFallback}>
                <Ionicons name="person-outline" size={34} color={c.secondary} />
              </View>
            )}
            <View pointerEvents="none" style={styles.avatarCamera}>
              <Ionicons name="camera" size={12} color="#fff" />
            </View>
          </Pressable>

          <Pressable
            style={({ pressed }) => [styles.identityText, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel={`编辑本机 ID，当前为 ${nickname}`}
            onPress={() => setEditingName(true)}
          >
            <View style={styles.nameRow}>
              <Text numberOfLines={1} style={styles.name}>{nickname}</Text>
              <Ionicons name="pencil-outline" size={13} color={c.muted} />
            </View>
            <Text style={styles.hint}>本机账号</Text>
          </Pressable>

          <View style={styles.identityActions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="编辑资料"
              onPress={() => setEditingProfile(true)}
              style={({ pressed }) => [styles.editBtn, pressed && styles.pressed]}
            >
              <Text style={styles.editBtnText}>编辑资料</Text>
            </Pressable>
            <Pressable
              ref={button}
              accessibilityRole="button"
              accessibilityLabel="切换本机账号"
              accessibilityState={{ expanded: Boolean(anchor) }}
              onPress={() => button.current?.measureInWindow((x, y, w, h) => setAnchor({ top: y + h + 8, right: Math.max(12, width - x - w) }))}
              style={({ pressed }) => [styles.account, pressed && styles.pressed]}
            >
              <Ionicons name="chevron-down" size={17} color={c.secondary} />
            </Pressable>
          </View>
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={profile.bio ? '编辑个人介绍' : '添加个人介绍'}
          onPress={() => setEditingBio(true)}
          style={({ pressed }) => [styles.bioRow, pressed && styles.pressed]}
        >
          {profile.bio ? (
            <Text numberOfLines={4} style={styles.bioText}>{profile.bio}</Text>
          ) : (
            <View style={styles.bioPlaceholderRow}>
              <Text style={styles.bioPlaceholder}>点击添加个人介绍，让大家认识你…</Text>
              <Ionicons name="create-outline" size={13} color={c.muted} />
            </View>
          )}
        </Pressable>

        <View style={styles.stats}>
          {([['all', '已导入'], ['likes', '喜欢'], ['favorites', '收藏']] as const).map(([key, label], index) => (
            <Pressable
              style={({ pressed }) => [styles.stat, index > 0 && styles.statDivider, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel={`${label} ${totals[key]} 条，查看${label}内容`}
              key={key}
              onPress={() => onSource(key)}
            >
              <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.65} style={styles.number}>{totals[key].toLocaleString()}</Text>
              <Text style={styles.label}>{label}</Text>
            </Pressable>
          ))}
        </View>
      </View>

      {editingName && <NameEditor value={nickname} onSave={rename} onClose={() => setEditingName(false)} />}
      <BioEditorModal
        visible={editingBio}
        value={profile.bio}
        onSave={bio => updateProfile({ bio })}
        onClose={() => setEditingBio(false)}
      />
      <ProfileEditorModal
        visible={editingProfile}
        nickname={nickname}
        profile={profile}
        onRename={rename}
        onUpdateProfile={updateProfile}
        onPickImage={pickProfileImage}
        onClearImage={clearProfileImage}
        onClose={() => setEditingProfile(false)}
      />
      {anchor && <AccountPicker anchor={anchor} onClose={() => setAnchor(null)} />}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { backgroundColor: c.background },
  cover: { width: '100%', backgroundColor: '#1f2332', overflow: 'hidden', justifyContent: 'flex-end' },
  coverFallback: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: '#1e2230' },
  glowRose: { position: 'absolute', width: 220, height: 220, borderRadius: 110, backgroundColor: '#fc2f5624', top: -70, right: -30 },
  glowBlue: { position: 'absolute', width: 200, height: 200, borderRadius: 100, backgroundColor: '#4876ff1a', bottom: -90, left: -20 },
  coverBadge: { position: 'absolute', right: 14, bottom: 24, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 9, height: 24, borderRadius: 12, backgroundColor: '#0000005c' },
  coverBadgeText: { color: '#ffffffd9', fontSize: 11.5, fontWeight: '500' },
  body: { backgroundColor: c.background, borderTopLeftRadius: 18, borderTopRightRadius: 18, marginTop: -16, paddingHorizontal: 18, paddingTop: 10, paddingBottom: 14, gap: 12 },
  identity: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  avatarWrap: { marginTop: -30, width: 80, height: 80, borderRadius: 40, borderWidth: 3, borderColor: c.background, backgroundColor: c.raised, alignItems: 'center', justifyContent: 'center' },
  avatarImage: { width: 74, height: 74, borderRadius: 37 },
  avatarFallback: { width: 74, height: 74, borderRadius: 37, backgroundColor: c.raised, alignItems: 'center', justifyContent: 'center' },
  avatarCamera: { position: 'absolute', right: 0, bottom: 0, width: 24, height: 24, borderRadius: 12, backgroundColor: '#2a2d3a', borderWidth: 2, borderColor: c.background, alignItems: 'center', justifyContent: 'center' },
  identityText: { flex: 1, minWidth: 0, paddingVertical: 2, gap: 3 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  name: { flexShrink: 1, color: c.text, fontSize: 20, lineHeight: 26, fontWeight: '700', letterSpacing: 0.2 },
  hint: { color: c.muted, fontSize: 12, lineHeight: 16 },
  identityActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  editBtn: { height: 34, paddingHorizontal: 12, borderRadius: 8, backgroundColor: c.raised, borderWidth: 1, borderColor: c.line, alignItems: 'center', justifyContent: 'center' },
  editBtnText: { color: c.text, fontSize: 12.5, fontWeight: '600' },
  account: { width: 34, height: 34, borderRadius: 17, borderWidth: 1, borderColor: c.line, backgroundColor: c.soft, alignItems: 'center', justifyContent: 'center' },
  bioRow: { paddingVertical: 2 },
  bioPlaceholderRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  bioPlaceholder: { color: c.muted, fontSize: 13, lineHeight: 19 },
  bioText: { color: c.secondary, fontSize: 13.5, lineHeight: 20 },
  stats: { flexDirection: 'row', paddingVertical: 8, backgroundColor: c.surface, borderWidth: 1, borderColor: c.line, borderRadius: 16 },
  stat: { flex: 1, minWidth: 0, alignItems: 'center', paddingHorizontal: 8, gap: 2 },
  statDivider: { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: '#ffffff14' },
  number: { color: c.text, fontSize: 20, lineHeight: 25, fontWeight: '700', fontVariant: ['tabular-nums'] },
  label: { color: c.muted, fontSize: 12, lineHeight: 16 },
  pressed: { opacity: 0.65 },
});
