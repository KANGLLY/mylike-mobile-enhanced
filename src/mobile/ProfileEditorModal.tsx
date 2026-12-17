import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useState } from 'react';
import { Image, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { meColors as c } from './me-theme';
import type { ProfileMeta } from './model';
import { Button, ui } from './ui';

const MAX_BIO = 120;

export function BioEditorModal({
  visible,
  value,
  onSave,
  onClose,
}: {
  visible: boolean;
  value: string;
  onSave: (bio: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const [text, setText] = useState(value);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (visible) setText(value);
  }, [visible, value]);

  async function save() {
    if (busy) return;
    setBusy(true);
    try {
      await onSave(text);
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal transparent visible={visible} animationType="fade" onRequestClose={() => { if (!busy) onClose(); }}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.overlay}>
        <Pressable accessibilityLabel="关闭个人介绍编辑" style={StyleSheet.absoluteFill} onPress={() => { if (!busy) onClose(); }} />
        <SafeAreaView edges={['bottom']} style={styles.sheet}>
          <View style={styles.sheetHead}>
            <Text style={ui.title}>个人介绍</Text>
            <Text style={styles.counter}>{text.length} / {MAX_BIO}</Text>
          </View>
          <TextInput
            accessibilityLabel="个人介绍输入框"
            autoFocus
            multiline
            maxLength={MAX_BIO}
            placeholder="介绍一下自己吧（仅保存在本机，不修改抖音账号）"
            placeholderTextColor={c.muted}
            value={text}
            onChangeText={setText}
            textAlignVertical="top"
            style={styles.bioInput}
          />
          <View style={ui.row}>
            <Button title="取消" style={styles.secondaryButton} disabled={busy} onPress={onClose} />
            <Button title={busy ? '保存中…' : '保存'} style={styles.button} selected disabled={busy} onPress={() => void save()} />
          </View>
        </SafeAreaView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export function ProfileEditorModal({
  visible,
  nickname,
  profile,
  onRename,
  onUpdateProfile,
  onPickImage,
  onClearImage,
  onClose,
}: {
  visible: boolean;
  nickname: string;
  profile: ProfileMeta;
  onRename: (value: string) => Promise<void>;
  onUpdateProfile: (patch: Partial<ProfileMeta>) => Promise<boolean>;
  onPickImage: (slot: 'avatar' | 'background') => Promise<boolean>;
  onClearImage: (slot: 'avatar' | 'background') => Promise<boolean>;
  onClose: () => void;
}) {
  const [nameText, setNameText] = useState(nickname);
  const [bioText, setBioText] = useState(profile.bio);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState<'avatar' | 'background' | null>(null);
  const [error, setError] = useState('');
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [bgFailed, setBgFailed] = useState(false);

  useEffect(() => {
    if (visible) {
      setNameText(nickname);
      setBioText(profile.bio);
      setError('');
    }
  }, [visible, nickname, profile.bio]);

  useEffect(() => setAvatarFailed(false), [profile.avatarUri]);
  useEffect(() => setBgFailed(false), [profile.backgroundUri]);

  async function pick(slot: 'avatar' | 'background') {
    if (busy || picking) return;
    setPicking(slot);
    try {
      await onPickImage(slot);
    } finally {
      setPicking(null);
    }
  }

  async function save() {
    if (busy || picking) return;
    setBusy(true);
    setError('');
    try {
      const trimmedName = nameText.trim();
      if (trimmedName !== nickname) {
        await onRename(trimmedName);
      }
      if (bioText.trim() !== profile.bio) {
        await onUpdateProfile({ bio: bioText });
      }
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '保存失败，请重试。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal transparent visible={visible} animationType="fade" onRequestClose={() => { if (!busy && !picking) onClose(); }}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.overlay}>
        <Pressable accessibilityLabel="关闭编辑资料" style={StyleSheet.absoluteFill} onPress={() => { if (!busy && !picking) onClose(); }} />
        <SafeAreaView edges={['bottom']} style={[styles.sheet, styles.editorSheet]}>
          <View style={styles.sheetHead}>
            <Text style={ui.title}>编辑资料</Text>
            <Pressable hitSlop={10} disabled={busy || Boolean(picking)} onPress={onClose}>
              <Ionicons name="close" size={22} color={c.secondary} />
            </Pressable>
          </View>
          <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.editorBody}>
            <View style={styles.previewWrap}>
              <Pressable accessibilityRole="button" accessibilityLabel="更换背景图" disabled={busy || Boolean(picking)} onPress={() => void pick('background')} style={styles.previewCover}>
                {profile.backgroundUri && !bgFailed ? (
                  <Image source={{ uri: profile.backgroundUri }} resizeMode="cover" style={StyleSheet.absoluteFill} onError={() => setBgFailed(true)} />
                ) : (
                  <View style={styles.previewCoverFallback}>
                    <View style={styles.previewGlowA} />
                    <View style={styles.previewGlowB} />
                  </View>
                )}
                <View style={styles.coverActionRow}>
                  <View style={styles.miniPill}>
                    <Ionicons name="image-outline" size={13} color="#fff" />
                    <Text style={styles.miniPillText}>{picking === 'background' ? '选择中…' : '更换背景'}</Text>
                  </View>
                  {Boolean(profile.backgroundUri) && (
                    <Pressable hitSlop={6} disabled={busy || Boolean(picking)} onPress={() => void onClearImage('background')} style={styles.miniPill}>
                      <Text style={styles.miniPillText}>恢复默认</Text>
                    </Pressable>
                  )}
                </View>
              </Pressable>
              <View style={styles.previewAvatarRow}>
                <Pressable accessibilityRole="button" accessibilityLabel="更换头像" disabled={busy || Boolean(picking)} onPress={() => void pick('avatar')} style={styles.previewAvatarRing}>
                  {profile.avatarUri && !avatarFailed ? (
                    <Image source={{ uri: profile.avatarUri }} resizeMode="cover" style={styles.previewAvatarImage} onError={() => setAvatarFailed(true)} />
                  ) : (
                    <View style={styles.previewAvatarFallback}>
                      <Ionicons name="person-outline" size={28} color={c.secondary} />
                    </View>
                  )}
                  <View style={styles.avatarCamera}>
                    <Ionicons name="camera" size={12} color="#fff" />
                  </View>
                </Pressable>
                <View style={styles.avatarActions}>
                  <Pressable disabled={busy || Boolean(picking)} onPress={() => void pick('avatar')} style={styles.inlineBtn}>
                    <Text style={styles.inlineBtnText}>{picking === 'avatar' ? '选择中…' : '更换头像'}</Text>
                  </Pressable>
                  {Boolean(profile.avatarUri) && (
                    <Pressable disabled={busy || Boolean(picking)} onPress={() => void onClearImage('avatar')} style={styles.inlineBtn}>
                      <Text style={[styles.inlineBtnText, { color: c.muted }]}>恢复默认</Text>
                    </Pressable>
                  )}
                </View>
              </View>
            </View>

            <View style={styles.field}>
              <Text style={styles.fieldLabel}>自定义 ID / 昵称</Text>
              <TextInput
                accessibilityLabel="本机账号昵称"
                maxLength={40}
                value={nameText}
                onChangeText={setNameText}
                placeholder="输入昵称"
                placeholderTextColor={c.muted}
                style={styles.input}
                returnKeyType="next"
              />
            </View>

            <View style={styles.field}>
              <View style={styles.sheetHead}>
                <Text style={styles.fieldLabel}>个人介绍 / 签名</Text>
                <Text style={styles.counter}>{bioText.length} / {MAX_BIO}</Text>
              </View>
              <TextInput
                accessibilityLabel="个人介绍"
                multiline
                maxLength={MAX_BIO}
                value={bioText}
                onChangeText={setBioText}
                placeholder="介绍一下自己，让大家认识你…"
                placeholderTextColor={c.muted}
                textAlignVertical="top"
                style={styles.bioInput}
              />
            </View>

            <Text style={ui.muted}>头像、背景与个人介绍仅保存在当前本机账号，不改动抖音账号。</Text>
            {Boolean(error) && <Text style={ui.error}>{error}</Text>}
          </ScrollView>

          <View style={ui.row}>
            <Button title="取消" style={styles.secondaryButton} disabled={busy || Boolean(picking)} onPress={onClose} />
            <Button title={busy ? '保存中…' : '保存'} style={styles.button} selected disabled={busy || Boolean(picking)} onPress={() => void save()} />
          </View>
        </SafeAreaView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: '#00000099' },
  sheet: { backgroundColor: '#1e1f26', padding: 20, borderTopLeftRadius: 22, borderTopRightRadius: 22, borderWidth: 1, borderColor: c.line, gap: 14 },
  editorSheet: { maxHeight: '86%' },
  editorBody: { gap: 16, paddingBottom: 4 },
  sheetHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  counter: { color: c.muted, fontSize: 12, fontVariant: ['tabular-nums'] },
  previewWrap: { borderRadius: 16, overflow: 'hidden', backgroundColor: '#16171d', borderWidth: 1, borderColor: c.line },
  previewCover: { height: 108, backgroundColor: '#232634', overflow: 'hidden', justifyContent: 'flex-end', padding: 10 },
  previewCoverFallback: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: '#222534' },
  previewGlowA: { position: 'absolute', width: 180, height: 180, borderRadius: 90, backgroundColor: '#fc2f5622', top: -70, right: -30 },
  previewGlowB: { position: 'absolute', width: 150, height: 150, borderRadius: 75, backgroundColor: '#4c7dff1c', bottom: -60, left: -20 },
  coverActionRow: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  miniPill: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, height: 26, borderRadius: 13, backgroundColor: '#00000070' },
  miniPillText: { color: '#fff', fontSize: 12, fontWeight: '500' },
  previewAvatarRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingBottom: 14, paddingTop: 6 },
  previewAvatarRing: { marginTop: -30, width: 68, height: 68, borderRadius: 34, borderWidth: 3, borderColor: '#16171d', backgroundColor: c.raised, alignItems: 'center', justifyContent: 'center' },
  previewAvatarImage: { width: 62, height: 62, borderRadius: 31 },
  previewAvatarFallback: { width: 62, height: 62, borderRadius: 31, backgroundColor: c.raised, alignItems: 'center', justifyContent: 'center' },
  avatarCamera: { position: 'absolute', right: -1, bottom: -1, width: 22, height: 22, borderRadius: 11, backgroundColor: '#2b2d38', borderWidth: 1.5, borderColor: '#16171d', alignItems: 'center', justifyContent: 'center' },
  avatarActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  inlineBtn: { paddingHorizontal: 12, height: 30, borderRadius: 8, backgroundColor: '#2a2c37', alignItems: 'center', justifyContent: 'center' },
  inlineBtnText: { color: c.text, fontSize: 12.5, fontWeight: '500' },
  field: { gap: 8 },
  fieldLabel: { color: c.secondary, fontSize: 13, fontWeight: '600' },
  input: { color: c.text, fontSize: 16, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 12, backgroundColor: '#15161c', borderWidth: 1, borderColor: c.line },
  bioInput: { color: c.text, fontSize: 15, lineHeight: 22, minHeight: 96, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 12, backgroundColor: '#15161c', borderWidth: 1, borderColor: c.line },
  button: { flex: 1, borderRadius: 14, minHeight: 44 },
  secondaryButton: { flex: 1, borderRadius: 14, minHeight: 44, backgroundColor: '#ffffff0d' },
});
