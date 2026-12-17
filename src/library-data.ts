import type { SQLiteDatabase } from 'expo-sqlite';
import type { LibraryImport } from './library-format';

export const librarySchema = `
        PRAGMA journal_mode = WAL;
        PRAGMA busy_timeout = 3000;
        CREATE TABLE IF NOT EXISTS library_works (
          id TEXT PRIMARY KEY NOT NULL,
          title TEXT NOT NULL,
          author TEXT NOT NULL,
          published_at INTEGER,
          kind TEXT NOT NULL,
          cover_url TEXT,
          source_order INTEGER,
          source_label TEXT NOT NULL,
          exported_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS library_published ON library_works(published_at DESC, id DESC);
        CREATE TABLE IF NOT EXISTS library_memberships (
          source TEXT NOT NULL,
          work_id TEXT NOT NULL REFERENCES library_works(id),
          order_run INTEGER NOT NULL DEFAULT 0,
          position INTEGER,
          time_from INTEGER, time_to INTEGER,
          PRIMARY KEY(source, work_id)
        );
        CREATE TABLE IF NOT EXISTS library_folders (
          id TEXT PRIMARY KEY NOT NULL,
          title TEXT NOT NULL,
          exported_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS library_folder_works (
          folder_id TEXT NOT NULL REFERENCES library_folders(id),
          work_id TEXT NOT NULL REFERENCES library_works(id),
          PRIMARY KEY(folder_id, work_id)
        );
        CREATE TABLE IF NOT EXISTS review_bookmark (
          singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
          queue TEXT NOT NULL,
          work_id TEXT NOT NULL,
          point_kind TEXT,
          point_value REAL
        );
      `;

// Older builds inserted each membership in encounter order, even when another
// list later overwrote library_works.source_order. Use that per-list fallback.
export async function migrateMembershipOrder(db: SQLiteDatabase) {
  const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(library_memberships)');
  if (!columns.some(c => c.name === 'order_run')) {
    await db.execAsync('ALTER TABLE library_memberships ADD COLUMN order_run INTEGER NOT NULL DEFAULT 0');
  }
  for (const name of ['time_from', 'time_to']) {
    if (!columns.some(c => c.name === name)) await db.execAsync(`ALTER TABLE library_memberships ADD COLUMN ${name} INTEGER`);
  }
  if (!columns.some(c => c.name === 'position')) {
    await db.execAsync('ALTER TABLE library_memberships ADD COLUMN position INTEGER');
  }
}

export const membershipOrder = 'membership.order_run DESC,COALESCE(membership.position,membership.rowid) ASC';

export async function duplicateCount(file: LibraryImport, db: SQLiteDatabase): Promise<number> {

  let count = 0;
  for (let offset = 0; offset < file.works.length; offset += 400) {
    const ids = file.works.slice(offset, offset + 400).map(({ id }) => id);
    const row = await db.getFirstAsync<{ count: number }>(
      `SELECT count(*) AS count FROM library_memberships
       WHERE source = ? AND work_id IN (${ids.map(() => '?').join(',')})`,
      [file.source, ...ids],
    );
    count += row?.count ?? 0;
  }
  return count;
}

export async function mergeLibrary(file: LibraryImport, db: SQLiteDatabase): Promise<void> {

  await db.withExclusiveTransactionAsync(async (txn) => {
    for (let offset = 0; offset < file.works.length; offset += 100) {
      const rows = file.works.slice(offset, offset + 100);
      const values = rows.flatMap((work) => [
        work.id, work.title, work.author, work.publishedAt, work.kind, work.coverUrl,
        work.sourceOrder, file.sourceLabel, file.exportedAt,
      ]);
      await txn.runAsync(`
        INSERT INTO library_works
          (id,title,author,published_at,kind,cover_url,source_order,source_label,exported_at)
        VALUES ${rows.map(() => '(?,?,?,?,?,?,?,?,?)').join(',')}
        ON CONFLICT(id) DO UPDATE SET
          title=excluded.title, author=excluded.author, published_at=excluded.published_at,
          kind=excluded.kind, cover_url=coalesce(excluded.cover_url,library_works.cover_url),
          source_order=coalesce(excluded.source_order,library_works.source_order),
          source_label=excluded.source_label, exported_at=excluded.exported_at
        WHERE excluded.exported_at >= library_works.exported_at`, values);
      // A new scan replaces the prefix it has actually seen. Replayed pages
      // in the same scan keep the first occurrence, including after a resume.
      await txn.runAsync(`
        INSERT INTO library_memberships (source, work_id, order_run, position, time_from, time_to)
        VALUES ${rows.map(() => '(?,?,?,?,?,?)').join(',')}
        ON CONFLICT(source, work_id) DO UPDATE SET
          order_run=excluded.order_run, position=excluded.position,
          time_from=CASE WHEN excluded.time_from IS NULL THEN library_memberships.time_from
            WHEN excluded.time_to >= library_memberships.time_from AND excluded.time_from <= library_memberships.time_to
            THEN max(excluded.time_from,library_memberships.time_from) ELSE excluded.time_from END,
          time_to=CASE WHEN excluded.time_to IS NULL THEN library_memberships.time_to
            WHEN excluded.time_to >= library_memberships.time_from AND excluded.time_from <= library_memberships.time_to
            THEN min(excluded.time_to,library_memberships.time_to) ELSE excluded.time_to END
        WHERE excluded.order_run > library_memberships.order_run
           OR (excluded.order_run = library_memberships.order_run
             AND (library_memberships.position IS NULL OR excluded.position < library_memberships.position))`,
        rows.flatMap((work, i) => [file.source, work.id, file.orderRun ?? file.exportedAt, work.sourceOrder ?? offset + i, work.actionWindow?.[0] ?? null, work.actionWindow?.[1] ?? null]));
    }
    for (const { id, title, workIds } of file.folders) {
      await txn.runAsync(`
        INSERT INTO library_folders (id, title, exported_at) VALUES (?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET title=excluded.title, exported_at=excluded.exported_at
        WHERE excluded.exported_at >= library_folders.exported_at`, id, title, file.exportedAt);
      for (let offset = 0; offset < workIds.length; offset += 400) {
        const members = workIds.slice(offset, offset + 400);
        await txn.runAsync(`
          INSERT OR IGNORE INTO library_folder_works (folder_id, work_id)
          VALUES ${members.map(() => '(?,?)').join(',')}`, members.flatMap((workId) => [id, workId]));
      }
    }
  });
}
