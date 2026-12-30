import { rm } from 'node:fs/promises';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { readLineBlame } from '../server/git/blame.ts';
import { gitFixture, type GitFixture } from './helpers/gitFixture.ts';

let repo: GitFixture;
beforeEach(async () => { repo = await gitFixture(); });
afterEach(async () => { await rm(repo.dir, { recursive: true, force: true }); });

test('이름이 바뀐 파일의 줄 이력을 이전 경로까지 따라간다', async () => {
  const old = '이전 파일.ts';
  const path = '새 파일.ts';
  const context = 'alpha\nbeta\ngamma\ndelta\n';
  const initial = await repo.commit({ [old]: context + 'first\n' }, '최초 작성');
  await repo.commit({ [old]: null, [path]: context + 'first\n' }, '이름 변경');
  const edited = await repo.commit({ [path]: context + 'second\n' }, '줄 수정');
  await repo.commit({ [path]: context + 'third\n' }, '이후 수정');
  const source = { kind: 'commits', from: edited, to: edited } as const;

  const newSide = await readLineBlame(repo.dir, { path, line: 5, diff: { source, side: 'new' } });
  const oldSide = await readLineBlame(repo.dir, { path, line: 5, diff: { source, side: 'old' } });
  expect(newSide.commits[0]).toMatchObject({ sha: edited, author: 'Tester', subject: '줄 수정' });
  expect(newSide.commits.map(commit => commit.sha)).toEqual([edited, initial]);
  expect(oldSide.commits.map(commit => commit.sha)).toEqual([initial]);
});

test('스테이징된 버전과 워크트리에서 같은 줄 번호의 이력을 구분한다', async () => {
  const path = 'file.ts';
  const first = await repo.commit({ [path]: 'header\nfirst\nfooter\n' }, '최초 작성');
  const last = await repo.commit({ [path]: 'header\nsecond\nfooter\n' }, '줄 수정');
  await repo.write({ [path]: 'header\nstaged\nfooter\n' });
  await repo.run(['add', path]);
  await repo.write({ [path]: 'added\nheader\nworking\nfooter\n' });
  const staged = await readLineBlame(repo.dir, { path, line: 2, diff: { source: { kind: 'staged' }, side: 'new' } });
  const working = await readLineBlame(repo.dir, { path, line: 3 });
  expect(staged.uncommitted).toBe(true);
  expect(staged.commits.map(commit => commit.sha)).toEqual([last, first]);
  expect(working).toEqual(staged);
  expect(await readLineBlame(repo.dir, { path, line: 1 })).toEqual({ uncommitted: true, commits: [], truncated: false });
});
