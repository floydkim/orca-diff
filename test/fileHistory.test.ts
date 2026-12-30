import { rm } from 'node:fs/promises';
import { expect, test } from 'vitest';
import { readLineBlame } from '../server/git/blame.ts';
import { listFileHistory, readFilePair, readFileSnapshot, readPatch } from '../server/git/changes.ts';
import type { Change, Source } from '../server/shared/types.ts';
import { gitFixture } from './helpers/gitFixture.ts';

test('이름이 바뀐 파일의 각 커밋에서 당시 경로와 내용을 읽는다', async () => {
  const repo = await gitFixture();
  try {
    const oldPath = '이전 [이름].ts';
    const path = '새 이름.ts';
    const original = 'export const value = 1;\n';
    const modified = 'export const value = 2;\n';
    const originalSha = await repo.commit({ [oldPath]: original }, '파일 작성');
    const renamedSha = await repo.commit({ [oldPath]: null, [path]: original }, '파일 이름 변경');
    const modifiedSha = await repo.commit({ [path]: modified }, '파일 수정');
    const deletedSha = await repo.commit({ [path]: null }, '파일 삭제');

    const { entries } = await listFileHistory(repo.dir, path, 'HEAD');
    expect(entries.map((entry) => [entry.sha, entry.path, entry.deleted])).toEqual([
      [deletedSha, path, true],
      [modifiedSha, path, false],
      [renamedSha, path, false],
      [originalSha, oldPath, false],
    ]);
    const atRename = await listFileHistory(repo.dir, path, renamedSha);
    expect(atRename.entries.map((entry) => entry.sha)).toEqual([renamedSha, originalSha]);
    expect(await readFileSnapshot(repo.dir, oldPath, originalSha)).toBe(original);
    expect(await readFileSnapshot(repo.dir, path, modifiedSha)).toBe(modified);
    await expect(readFileSnapshot(repo.dir, path, deletedSha)).rejects.toThrow('이 커밋에 파일이 없습니다');
  } finally {
    await rm(repo.dir, { recursive: true, force: true });
  }
});

test('이름 변경 전후에 선택한 커밋으로 코드와 줄 이력을 비교한다', async () => {
  const repo = await gitFixture();
  try {
    const oldPath = '이전 이름.ts';
    const path = '새 이름.ts';
    const original = 'export const value = 1;\n';
    const modified = 'export const value = 2;\n';
    await repo.commit({ [oldPath]: 'export const value = 0;\n' }, '파일 작성');
    const from = await repo.commit({ [oldPath]: original }, '값 수정');
    await repo.commit({ [oldPath]: null, [path]: original }, '이름 변경');
    const to = await repo.commit({ [path]: modified }, '값 다시 수정');
    const source: Source = { kind: 'commits', from, to, compareSnapshots: true };
    const change: Change = { path, oldPath, status: 'R', binary: false };

    expect(await readFilePair(repo.dir, source, change)).toMatchObject({ original, modified });
    const { patch } = await readPatch(repo.dir, source, change);
    expect(patch).toContain('-' + original + '+' + modified);
    const blame = await readLineBlame(repo.dir, { path: oldPath, line: 1, diff: { source, side: 'old' } });
    expect(blame.commits[0].sha).toBe(from);
  } finally {
    await rm(repo.dir, { recursive: true, force: true });
  }
});

test('새 커밋이 생겨도 다음 페이지에서 이름 변경 전 이력을 이어 본다', async () => {
  const repo = await gitFixture();
  try {
    const oldPath = 'old.ts';
    const path = 'new.ts';
    const firstSha = await repo.commit({ [oldPath]: 'version 0\n' }, '파일 작성');
    const renamedSha = await repo.commit({ [oldPath]: null, [path]: 'version 0\n' }, '이름 변경');
    for (let version = 1; version <= 19; version++) {
      await repo.commit({ [path]: `version ${version}\n` }, `수정 ${version}`);
    }

    const firstPage = await listFileHistory(repo.dir, path, 'HEAD');
    expect(firstPage.entries).toHaveLength(20);
    expect(firstPage.entries.at(-1)).toMatchObject({ sha: renamedSha, path });
    if (!firstPage.next) throw new Error('다음 페이지가 없습니다');
    await repo.commit({ [path]: 'version 20\n' }, '다음 수정');
    const { ref, offset } = firstPage.next;
    const secondPage = await listFileHistory(repo.dir, path, ref, offset);
    expect(secondPage.entries).toMatchObject([{ sha: firstSha, path: oldPath }]);
    expect(secondPage.next).toBeNull();
  } finally {
    await rm(repo.dir, { recursive: true, force: true });
  }
});
