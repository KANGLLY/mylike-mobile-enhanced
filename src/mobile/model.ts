import type { LibraryFilter, LibraryWork } from '../library-format.ts';
import { membershipOrder } from '../library-data.ts';
import { publicationBounds, type PublicationPeriod } from '../library-period.ts';

export type Source = 'all' | 'likes' | 'favorites';
export type HomePlaybackRanges = Partial<Record<Source, string[]>>;
export type PositionRange = { start: number; end?: number };
export type ListOrder = 'action' | 'published';
export type Scope = { source: Source; order?: ListOrder; positions?: PositionRange; orderSource?: 'likes' | 'favorites'; search?: string; filter?: LibraryFilter; period?: PublicationPeriod; periods?: readonly string[]; folderId?: string | null; author?: string };
export type Work = LibraryWork & { liked: boolean; saved: boolean };
export type Point = { kind: 'video' | 'gallery'; value: number };
export type Session = { ids: string[]; index: number; mode: 'ordered' | 'shuffle'; point: Point | null };
export type CommentTheme = 'dark' | 'light';
export type CommentButtonSide = 'right' | 'left';
export type ProfileMeta = { avatarUri: string; backgroundUri: string; bio: string };
export const defaultProfileMeta: ProfileMeta = { avatarUri: '', backgroundUri: '', bio: '' };
export type Preferences = {
  auto: boolean; rate: number; clear: boolean;
  prefetchComments: boolean;
  showHomeTopControls: boolean;
  danmaku: boolean; danmakuOpacity: number; danmakuFontSize: number; danmakuSpeed: number; danmakuLines: number;
  commentTheme: CommentTheme;
  commentButtonSide: CommentButtonSide;
  commentLongPressSwitch: boolean;
  bottomOffset: number; meBottomOffset: number;
  seekOffset: number; seekHitExpand: number; captionOffset: number; toolbarOffset: number; commentOffset: number;
  detailSeekOffset: number; detailCaptionOffset: number; detailToolbarOffset: number; detailCommentOffset: number;
  listOrder: ListOrder;
  actionRanges: HomePlaybackRanges;
  positionRanges: Partial<Record<Source, PositionRange>>;
  homeRanges: HomePlaybackRanges;
};
export const defaultPreferences: Preferences = {
  auto: false, rate: 1, clear: false,
  prefetchComments: false,
  showHomeTopControls: true,
  danmaku: false, danmakuOpacity: 80, danmakuFontSize: 16, danmakuSpeed: 1, danmakuLines: 6,
  commentTheme: 'dark',
  commentButtonSide: 'right',
  commentLongPressSwitch: true,
  bottomOffset: 0, meBottomOffset: 0,
  seekOffset: 0, seekHitExpand: 0, captionOffset: 0, toolbarOffset: 0, commentOffset: 0,
  detailSeekOffset: 28, detailCaptionOffset: 28, detailToolbarOffset: 28, detailCommentOffset: 0,
  listOrder: 'action', actionRanges: {}, positionRanges: {}, homeRanges: {},
};
export function channelOrder(source: Source, preferences: Preferences): ListOrder {
  return source === 'all' ? 'published' : preferences.listOrder;
}
export function channelRanges(source: Source, preferences: Preferences) {
  return channelOrder(source, preferences) === 'action' ? preferences.actionRanges : preferences.homeRanges;
}
export const rates = [0.75, 1, 1.25, 1.5, 2, 3];
export const mobileSchema = `
  CREATE TABLE IF NOT EXISTS mobile_marks (
    work_id TEXT PRIMARY KEY NOT NULL, liked INTEGER, saved INTEGER,
    CHECK(liked IS NULL OR liked IN (0,1)), CHECK(saved IS NULL OR saved IN (0,1))
  );
  CREATE TABLE IF NOT EXISTS mobile_state (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS mobile_action_order (
    seq INTEGER PRIMARY KEY, source TEXT NOT NULL, work_id TEXT NOT NULL, acted_at INTEGER, UNIQUE(source,work_id)
  );
  CREATE TABLE IF NOT EXISTS mobile_folders (id TEXT PRIMARY KEY NOT NULL,title TEXT,is_local INTEGER NOT NULL DEFAULT 0,deleted INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS mobile_group_resets (work_id TEXT PRIMARY KEY NOT NULL);
  CREATE TABLE IF NOT EXISTS mobile_folder_memberships (folder_id TEXT NOT NULL,work_id TEXT NOT NULL,PRIMARY KEY(folder_id,work_id));
  CREATE INDEX IF NOT EXISTS mobile_member_work ON mobile_folder_memberships(work_id);
  CREATE TABLE IF NOT EXISTS mobile_history (work_id TEXT PRIMARY KEY NOT NULL,watched_at INTEGER NOT NULL,point_kind TEXT,point_value REAL);
  CREATE INDEX IF NOT EXISTS mobile_recent ON mobile_history(watched_at DESC,work_id DESC);
  CREATE TABLE IF NOT EXISTS mobile_searches (term TEXT PRIMARY KEY NOT NULL,used_at INTEGER NOT NULL);
`;
const imported = (source: string) => `EXISTS(SELECT 1 FROM library_memberships b WHERE b.work_id=w.id AND b.source='${source}')`;
export const effectiveLike = `COALESCE(m.liked,${imported('likes')})`;
export const effectiveSave = `COALESCE(m.saved,${imported('favorites')})`;
export const workFrom = 'FROM library_works w LEFT JOIN mobile_marks m ON m.work_id=w.id';
export const workColumns = 'w.id,w.title,w.author,w.published_at AS publishedAt,w.kind,w.cover_url AS coverUrl';
export const workSelect = `SELECT ${workColumns},w.source_order AS sourceOrder,${effectiveLike} AS liked,${effectiveSave} AS saved ${workFrom}`;
export const folderSelect = `SELECT f.id,COALESCE(o.title,f.title) title,0 local FROM library_folders f LEFT JOIN mobile_folders o ON o.id=f.id WHERE COALESCE(o.deleted,0)=0
  UNION ALL SELECT o.id,o.title,1 local FROM mobile_folders o WHERE o.is_local=1 AND o.deleted=0 AND NOT EXISTS(SELECT 1 FROM library_folders f WHERE f.id=o.id)`;
export const folderLink = `(EXISTS(SELECT 1 FROM mobile_folder_memberships b WHERE b.work_id=w.id AND b.folder_id=f.id)
  OR (NOT EXISTS(SELECT 1 FROM mobile_group_resets r WHERE r.work_id=w.id) AND EXISTS(SELECT 1 FROM library_folder_works b WHERE b.work_id=w.id AND b.folder_id=f.id)))`;

const monthOf = (field: string) => `strftime('%Y-%m',${field}/1000.0,'unixepoch','+8 hours')`;
const actionMonth = `(CASE WHEN action.seq IS NOT NULL THEN ${monthOf('action.acted_at')}
  WHEN ${monthOf('membership.time_from')}=${monthOf('membership.time_to')} THEN ${monthOf('membership.time_from')} END)`;
function useActionMonth(scope: Scope) {
  return scope.order === 'action';
}
export function whereScope(scope: Scope, ignorePeriod = false, joined = false) {
  const clauses = ['1=1']; const values: (string | number)[] = [];
  if (scope.source === 'likes') clauses.push(joined ? 'COALESCE(m.liked,membership.work_id IS NOT NULL)=1' : `${effectiveLike}=1`);
  else if (scope.source === 'favorites') clauses.push(joined ? 'COALESCE(m.saved,membership.work_id IS NOT NULL)=1' : `${effectiveSave}=1`);
  else if (scope.source !== 'all') throw new Error('未知内容来源');
  if (scope.search?.trim()) {
    clauses.push('(instr(lower(w.title),lower(?))>0 OR instr(lower(w.author),lower(?))>0)');
    values.push(scope.search.trim(), scope.search.trim());
  }
  if (scope.author !== undefined) { clauses.push('w.author=?'); values.push(scope.author); }
  if (scope.filter === 'video') clauses.push("w.kind='video'");
  if (scope.filter === 'gallery') clauses.push("w.kind IN ('gallery','live-gallery')");
  if (scope.folderId && scope.source === 'favorites') {
    if (scope.folderId === 'unfiled') clauses.push(`NOT EXISTS(SELECT 1 FROM (${folderSelect}) f WHERE ${folderLink})`);
    else { clauses.push(`EXISTS(SELECT 1 FROM (${folderSelect}) f WHERE f.id=? AND ${folderLink})`); values.push(scope.folderId); }
  }
  if (!ignorePeriod && useActionMonth(scope)) {
    const period = scope.period;
    const tokens = period === 'unknown' ? ['unknown'] : period
      ? [String(period.year) + (period.month ? '-' + String(period.month).padStart(2, '0') : '')]
      : scope.periods ?? [];
    const options: string[] = [];
    if (tokens.includes('unknown')) options.push(`${actionMonth} IS NULL`);
    for (const length of [4, 7]) {
      const chosen = tokens.filter(t => t.length === length && PERIOD_TOKEN.test(t));
      if (!chosen.length) continue;
      options.push(`substr(${actionMonth},1,${length}) IN (${chosen.map(() => '?').join(',')})`);
      values.push(...chosen);
    }
    if (options.length) clauses.push('(' + options.join(' OR ') + ')');
  } else if (!ignorePeriod && scope.period === 'unknown') clauses.push("strftime('%Y-%m',w.published_at/1000.0,'unixepoch','+8 hours') IS NULL");
  else if (!ignorePeriod && scope.period && scope.period !== 'unknown') {
    clauses.push('w.published_at>=? AND w.published_at<?'); values.push(...publicationBounds(scope.period));
  } else if (!ignorePeriod && scope.periods && scope.periods.length > 0) {
    const periodClauses: string[] = [];
    for (const token of scope.periods) {
      if (token === 'unknown') {
        periodClauses.push("strftime('%Y-%m',w.published_at/1000.0,'unixepoch','+8 hours') IS NULL");
      } else {
        const yearOnly = token.match(/^(\d{4})$/);
        const yearMonth = token.match(/^(\d{4})-(\d{2})$/);
        if (yearOnly) {
          periodClauses.push('(w.published_at>=? AND w.published_at<?)');
          values.push(...publicationBounds({ year: Number(yearOnly[1]) }));
        } else if (yearMonth) {
          const month = Number(yearMonth[2]);
          if (month >= 1 && month <= 12) {
            periodClauses.push('(w.published_at>=? AND w.published_at<?)');
            values.push(...publicationBounds({ year: Number(yearMonth[1]), month }));
          }
        }
      }
    }
    if (periodClauses.length > 0) clauses.push(`(${periodClauses.join(' OR ')})`);
  }
  return { where: `WHERE ${clauses.join(' AND ')}`, values };
}
export function singleListOrder(totals: Record<Source, number>) {
  if (totals.all && totals.likes === totals.all && !totals.favorites) return 'likes';
  if (totals.all && totals.favorites === totals.all && !totals.likes) return 'favorites';
  return undefined;
}
export function orderedQuery(scope: Scope, fields: 'works' | 'ids' | 'export' | 'dates' | 'count') {
  const source = scope.source === 'all' ? scope.orderSource : scope.source;
  const byAction = scope.order === 'action' || (Boolean(source) && scope.order !== 'published');
  const q = whereScope(scope, fields === 'dates', Boolean(byAction && source));
  const position = byAction ? 'membership.position' : 'w.source_order';
  const columns = fields === 'ids' ? 'w.id' : fields === 'export' ? workColumns
    : fields === 'dates' ? `DISTINCT ${useActionMonth(scope) ? actionMonth : monthOf('w.published_at')} value`
    : fields === 'count' ? 'count(*) n'
    : `${workColumns},${position} AS sourceOrder,${effectiveLike} AS liked,${effectiveSave} AS saved`;
  const joins = byAction
    ? source
      ? `
    LEFT JOIN library_memberships membership ON membership.work_id=w.id AND membership.source=?
    LEFT JOIN mobile_action_order action ON action.work_id=w.id AND action.source=?`
      : `
    LEFT JOIN (
      SELECT work_id, order_run, position, time_from, time_to, rowid
      FROM (
        SELECT work_id, order_run, position, time_from, time_to, rowid,
          ROW_NUMBER() OVER (PARTITION BY work_id ORDER BY order_run DESC, COALESCE(position, rowid) ASC, CASE WHEN source='likes' THEN 0 ELSE 1 END) AS rn
        FROM library_memberships
      ) WHERE rn = 1
    ) membership ON membership.work_id=w.id
    LEFT JOIN (
      SELECT work_id, seq, acted_at
      FROM (
        SELECT work_id, seq, acted_at,
          ROW_NUMBER() OVER (PARTITION BY work_id ORDER BY seq DESC) AS rn
        FROM mobile_action_order
      ) WHERE rn = 1
    ) action ON action.work_id=w.id`
    : '';
  const values = byAction && source ? [source, source, ...q.values] : q.values;
  const order = fields === 'count' ? '' : fields === 'dates' ? 'ORDER BY value DESC'
    : byAction ? `ORDER BY action.seq DESC,${membershipOrder},w.id DESC` : 'ORDER BY w.published_at DESC,w.id DESC';
  return { sql: `SELECT ${columns} ${workFrom}${joins} ${q.where} ${order}`, values };
}
export function queueQuery(scope: Scope) {
  const query = orderedQuery(scope, 'ids');
  if (scope.positions && scope.order === 'action' && scope.source !== 'all') {
    const { start, end } = scope.positions;
    query.sql += ' LIMIT ? OFFSET ?';
    query.values.push(end == null ? -1 : end - start + 1, start - 1);
  }
  return query;
}

export function shuffled(ids: readonly string[], avoidFirst?: string, random = Math.random): string[] {
  const result = [...new Set(ids)];
  for (let i = result.length - 1; i > 0; i--) { const j = Math.min(i, Math.max(0, Math.floor(random() * (i + 1)))); [result[i], result[j]] = [result[j], result[i]]; }
  if (result.length > 1 && result[0] === avoidFirst) [result[0], result[1]] = [result[1], result[0]];
  return result;
}
export function parseSession(value: string | null): Session | null {
  if (!value) return null;
  try {
    const s = JSON.parse(value);
    if (!Array.isArray(s.ids) || !s.ids.length || s.ids.length > 100000 || !s.ids.every((id: unknown) => typeof id === 'string' && /^\d{1,30}$/.test(id)) || new Set(s.ids).size !== s.ids.length || !Number.isInteger(s.index) || s.index < 0 || s.index >= s.ids.length || !['ordered', 'shuffle'].includes(s.mode)) return null;
    const point = s.point && ['video', 'gallery'].includes(s.point.kind) && Number.isFinite(s.point.value) && s.point.value >= 0 ? { kind: s.point.kind, value: s.point.kind === 'gallery' ? Math.floor(s.point.value) : s.point.value } : null;
    return { ids: s.ids, index: s.index, mode: s.mode, point };
  } catch { return null; }
}
export function restoreSession(value: string | null, pool: readonly string[], mode: Session['mode'], refreshOrder = false): Session {
  const saved = parseSession(value); const allowed = new Set(pool);
  if (saved) {
    const ids = refreshOrder && saved.mode === 'ordered' ? [...allowed] : saved.ids.filter(id => allowed.has(id)); const id = saved.ids[saved.index]; const index = ids.indexOf(id);
    if (ids.length) return { ids, index: Math.max(0, index), mode: saved.mode, point: index >= 0 ? saved.point : null };
  }
  return { ids: mode === 'shuffle' ? shuffled(pool) : [...new Set(pool)], index: 0, mode, point: null };
}
export function parsePreferences(value: string | null): Preferences {
  try {
    const p = JSON.parse(value ?? '{}');
    const num = (raw: unknown, min: number, max: number, fallback: number) => {
      const n = typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback;
      return Math.min(max, Math.max(min, n));
    };
    return {
      auto: p.auto === true, clear: p.clear === true,
      prefetchComments: p.prefetchComments === true,
      showHomeTopControls: p.showHomeTopControls !== false,
      danmaku: p.danmaku === true,
      danmakuOpacity: Math.round(num(p.danmakuOpacity, 20, 100, 80)),
      danmakuFontSize: Math.round(num(p.danmakuFontSize, 12, 22, 16)),
      danmakuSpeed: Math.round(num(p.danmakuSpeed, 0.5, 2, 1) * 10) / 10,
      danmakuLines: Math.round(num(p.danmakuLines, 1, 10, 6)),
      commentTheme: p.commentTheme === 'light' ? 'light' : 'dark',
      commentButtonSide: p.commentButtonSide === 'left' ? 'left' : 'right',
      commentLongPressSwitch: p.commentLongPressSwitch !== false,
      bottomOffset: Math.round(num(p.bottomOffset, 0, 120, 0)),
      meBottomOffset: Math.round(num(p.meBottomOffset, 0, 120, 0)),
      rate: rates.includes(p.rate) ? p.rate : 1,
      seekOffset: Math.round(num(p.seekOffset, -20, 120, 0)),
      seekHitExpand: Math.round(num(p.seekHitExpand, 0, 80, 0)),
      captionOffset: Math.round(num(p.captionOffset, -20, 120, 0)),
      toolbarOffset: Math.round(num(p.toolbarOffset, -20, 120, 0)),
      commentOffset: Math.round(num(p.commentOffset, -80, 240, 0)),
      detailSeekOffset: Math.round(num(p.detailSeekOffset, -20, 120, 28)),
      detailCaptionOffset: Math.round(num(p.detailCaptionOffset, -20, 120, 28)),
      detailToolbarOffset: Math.round(num(p.detailToolbarOffset, -20, 120, 28)),
      detailCommentOffset: Math.round(num(p.detailCommentOffset, -80, 240, 0)),
      listOrder: p.listOrder === 'published' ? 'published' : 'action',
      actionRanges: parseHomeRanges(p.actionRanges),
      positionRanges: parsePositionRanges(p.positionRanges),
      homeRanges: parseHomeRanges(p.homeRanges),
    };
  }
  catch { return { ...defaultPreferences }; }
}
export function parseProfileMeta(value: string | null): ProfileMeta {
  try {
    const p = JSON.parse(value ?? '{}');
    if (!p || typeof p !== 'object' || Array.isArray(p)) return { ...defaultProfileMeta };
    const cleanUri = (raw: unknown) => typeof raw === 'string' && raw.length <= 2048 ? raw.trim() : '';
    const cleanBio = (raw: unknown) => typeof raw === 'string' ? raw.replace(/\r\n/g, '\n').trim().slice(0, 120) : '';
    return {
      avatarUri: cleanUri((p as Record<string, unknown>).avatarUri),
      backgroundUri: cleanUri((p as Record<string, unknown>).backgroundUri),
      bio: cleanBio((p as Record<string, unknown>).bio),
    };
  } catch { return { ...defaultProfileMeta }; }
}
function parsePositionRanges(raw: unknown): Preferences['positionRanges'] {
  const ranges: Preferences['positionRanges'] = {};
  for (const channel of ['likes','favorites'] as const) {
    const value = (raw as Preferences['positionRanges'])?.[channel];
    if (!value || !Number.isSafeInteger(value.start) || value.start < 1) continue;
    if (value.end != null && (!Number.isSafeInteger(value.end) || value.end < value.start)) continue;
    ranges[channel] = { start: value.start, end: value.end ?? undefined };
  }
  return ranges;
}
const PERIOD_TOKEN = /^(?:unknown|\d{4}(?:-(?:0[1-9]|1[0-2]))?)$/;
function parseHomeRanges(raw: unknown): HomePlaybackRanges {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const out: HomePlaybackRanges = {};
  for (const key of ['all', 'likes', 'favorites'] as const) {
    const list = obj[key];
    if (!Array.isArray(list)) continue;
    const cleaned = [...new Set(list.filter((v): v is string => typeof v === 'string' && PERIOD_TOKEN.test(v)))].slice(0, 600);
    if (cleaned.length > 0) out[key] = cleaned;
  }
  return out;
}
export function swipeStep(distance: number, velocity: number, extent: number): -1 | 0 | 1 {
  'worklet';
  if (extent <= 0 || !Number.isFinite(distance) || !Number.isFinite(velocity)) return 0;
  const flick = Math.abs(distance) > 24 && Math.abs(velocity) > 750 && Math.sign(distance) === Math.sign(velocity);
  if (Math.abs(distance) < extent / 3 && !flick) return 0;
  return distance < 0 ? 1 : -1;
}
