import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import type { MobileStore } from './store';
import type { LibrarySource } from '../library-format.ts';
import { buildCollectionLibrary } from './export-likes-format.ts';

export async function exportCollectionToFile(store: MobileStore, source: LibrarySource): Promise<{ count: number; fileName: string }> {
  const { rows, folders } = await store.exportCollection(source);
  const label = source === 'favorites' ? '收藏' : '喜欢';
  if (!rows.length) throw new Error(`本机还没有${label}的作品，请先在“更多”里选择“从抖音更新${label}”。`);
  const json = buildCollectionLibrary(rows, source === 'favorites' ? folders : null);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `mylike-${source}-${stamp}.json`;
  const cache = FileSystem.cacheDirectory;
  if (!cache) throw new Error('无法访问临时目录。');
  const uri = cache + fileName;
  await FileSystem.writeAsStringAsync(uri, json);
  if (!(await Sharing.isAvailableAsync())) throw new Error('当前设备不支持分享文件。');
  await Sharing.shareAsync(uri, { mimeType: 'application/json', dialogTitle: `保存${label}清单（JSON）` });
  return { count: rows.length, fileName };
}
