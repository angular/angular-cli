/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import assert from 'node:assert';
import { mkdir, mkdtemp, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { FileInvalidationTracker, FileUpdateType } from './file-invalidation-tracker';

describe('FileInvalidationTracker', () => {
  let root: string;

  beforeEach(async () => {
    const baseTmpDir = process.env['TEST_TMPDIR'];
    assert(baseTmpDir, 'TEST_TMPDIR is not set');
    root = await realpath(await mkdtemp(join(baseTmpDir, 'angular-cli-invalidation-tracker-')));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function createFile(relativePath: string, content = ''): Promise<string> {
    const fullPath = join(root, relativePath);
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, content);

    return fullPath;
  }

  it('returns an empty list when nothing is queued or passed to flush', async () => {
    const tracker = new FileInvalidationTracker();

    expect(await tracker.flush()).toEqual([]);
    expect(await tracker.flush([])).toEqual([]);
  });

  it('classifies tracked files that remain on disk as Changed', async () => {
    const file = await createFile('src/app.ts', 'export const a = 1;');
    const tracker = new FileInvalidationTracker();
    tracker.track([file]);
    tracker.queue([file]);

    expect(await tracker.flush()).toEqual([{ filePath: file, updateType: FileUpdateType.Changed }]);
  });

  it('classifies previously unknown files that exist on disk as Created and tracks them afterward', async () => {
    const file = await createFile('src/new.ts', 'export const n = 1;');
    const tracker = new FileInvalidationTracker();
    tracker.queue([file]);

    expect(await tracker.flush()).toEqual([{ filePath: file, updateType: FileUpdateType.Created }]);

    // Subsequent edits to the same file are reported as Changed.
    tracker.queue([file]);
    expect(await tracker.flush()).toEqual([{ filePath: file, updateType: FileUpdateType.Changed }]);
  });

  it('classifies tracked files removed from disk as Deleted and reports Created if recreated', async () => {
    const file = await createFile('src/temp.ts', 'export const t = 1;');
    const tracker = new FileInvalidationTracker();
    tracker.track([file]);

    await unlink(file);
    tracker.queue([file]);
    expect(await tracker.flush()).toEqual([{ filePath: file, updateType: FileUpdateType.Deleted }]);

    // Recreating the file emits Created again.
    await createFile('src/temp.ts', 'export const t = 2;');
    tracker.queue([file]);
    expect(await tracker.flush()).toEqual([{ filePath: file, updateType: FileUpdateType.Created }]);
  });

  it('classifies missing files as Deleted when they were not tracked', async () => {
    // For example, a file that was loaded by a build that failed before its files were tracked
    const missing = join(root, 'src', 'untracked.ts');
    const tracker = new FileInvalidationTracker();
    tracker.queue([missing]);

    expect(await tracker.flush()).toEqual([
      { filePath: missing, updateType: FileUpdateType.Deleted },
    ]);
  });

  it('omits unknown directories', async () => {
    const dir = join(root, 'src', 'folder');
    await mkdir(dir, { recursive: true });
    const tracker = new FileInvalidationTracker();
    tracker.queue([dir]);

    expect(await tracker.flush()).toEqual([]);
  });

  it('treats a tracked file replaced by a directory as Deleted', async () => {
    const target = await createFile('src/item');
    const tracker = new FileInvalidationTracker();
    tracker.track([target]);

    await unlink(target);
    await mkdir(target);
    tracker.queue([target]);

    expect(await tracker.flush()).toEqual([
      { filePath: target, updateType: FileUpdateType.Deleted },
    ]);
  });

  it('deduplicates paths across multiple queue calls, flush additionalFiles, and non-normalized paths', async () => {
    const file = await createFile('src/app/app.ts');
    const nonNormalized = join(root, 'src', 'app', '..', 'app', 'app.ts');
    const tracker = new FileInvalidationTracker();
    tracker.track([nonNormalized]);

    tracker.queue([file]);
    tracker.queue([nonNormalized]);

    expect(await tracker.flush([file, nonNormalized])).toEqual([
      { filePath: file, updateType: FileUpdateType.Changed },
    ]);

    // The queue is drained after flush.
    expect(await tracker.flush()).toEqual([]);
  });

  it('handles symbolic links to files and dangling symbolic links', async () => {
    const target = await createFile('store/lib.ts', 'export const x = 1;');
    const link = join(root, 'src', 'lib.ts');
    await mkdir(dirname(link), { recursive: true });
    await symlink(target, link);

    const tracker = new FileInvalidationTracker();
    tracker.queue([link]);
    expect(await tracker.flush()).toEqual([{ filePath: link, updateType: FileUpdateType.Created }]);

    // Removing the symlink target makes the symlink dangling, so it is reported as Deleted.
    await unlink(target);
    tracker.queue([link]);
    expect(await tracker.flush()).toEqual([{ filePath: link, updateType: FileUpdateType.Deleted }]);
  });

  it('clears tracked and queued files on clear()', async () => {
    const file = await createFile('src/app.ts');
    const tracker = new FileInvalidationTracker();
    tracker.track([file]);
    tracker.queue([file]);

    tracker.clear();

    expect(await tracker.flush()).toEqual([]);

    // After clear(), the previously tracked file is treated as Created again.
    expect(await tracker.flush([file])).toEqual([
      { filePath: file, updateType: FileUpdateType.Created },
    ]);
  });
});
