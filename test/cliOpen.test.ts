import { execFile } from 'node:child_process';
import { chmod, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { gitFixture, type GitFixture } from './helpers/gitFixture.ts';

const exec = promisify(execFile);
let fixture: GitFixture;
let server: ReturnType<typeof createServer>;
let url: URL;
let worktree: string;

beforeEach(async () => {
  fixture = await gitFixture();
  worktree = (await fixture.run(['rev-parse', '--show-toplevel'])).trim();
  server = createServer((_req, res) => res.end('ok'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('HTTP 포트가 없습니다.');
  url = new URL(`http://127.0.0.1:${address.port}/?${new URLSearchParams({ key: 'test', wt: worktree })}`);
  await fixture.commit({
    'bin/orca-diff.ts': await readFile(new URL('../bin/orca-diff.ts', import.meta.url), 'utf8'),
    'server/git/history.ts': await readFile(new URL('../server/git/history.ts', import.meta.url), 'utf8'),
    'server/git/run.ts': await readFile(new URL('../server/git/run.ts', import.meta.url), 'utf8'),
    'server/config.ts': `export const PORT = ${address.port}; export const CONFIG_DIR = ''; export const loadOrCreateKey = () => 'test';`,
    'package.json': '{"type":"module"}',
    'fake-bin/orca': `#!${process.execPath}
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync('orca.log', JSON.stringify(args) + '\\n');
if (args[1] === 'list') console.log(JSON.stringify({ result: { tabs: [{ url: ${JSON.stringify(url.href)}, browserPageId: 'existing' }] } }));
`,
    'fake-bin/open': '#!/bin/sh\nexit 1\n',
  }, '리뷰 저장소 준비');
  await chmod(join(worktree, 'fake-bin/orca'), 0o755);
  await chmod(join(worktree, 'fake-bin/open'), 0o755);
});

afterEach(async () => {
  const closed = once(server, 'close');
  server.close();
  await closed;
  await rm(fixture.dir, { recursive: true, force: true });
});

const run = (...args: string[]) => exec(process.execPath, [join(worktree, 'bin/orca-diff.ts'), ...args], {
  cwd: worktree,
  env: { ...process.env, PATH: `${join(worktree, 'fake-bin')}:${process.env.PATH}` },
});

const orcaCalls = async () => (await readFile(join(worktree, 'orca.log'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));

test('옵션 없이 열면 기존 탭으로 전환한다', async () => {
  await run();
  expect(await orcaCalls()).toEqual([
    ['tab', 'list', '--worktree', `path:${worktree}`, '--json'],
    ['tab', 'switch', '--page', 'existing', '--worktree', `path:${worktree}`, '--focus'],
  ]);
});

test('새 탭 옵션은 현재 체크아웃한 브랜치를 새 리뷰 탭으로 연다', async () => {
  await fixture.run(['switch', '-c', 'feat/current']);
  await run('--new');
  url.searchParams.set('branch', 'feat/current');
  expect(await orcaCalls()).toEqual([['tab', 'create', '--url', url.href, '--worktree', `path:${worktree}`]]);
});

test('지정한 브랜치로 새 탭을 열고 체크아웃된 브랜치를 유지한다', async () => {
  await fixture.run(['branch', 'feat/example']);
  await run('--branch', 'feat/example');
  url.searchParams.set('branch', 'feat/example');
  expect(await orcaCalls()).toEqual([['tab', 'create', '--url', url.href, '--worktree', `path:${worktree}`]]);
  expect((await fixture.run(['branch', '--show-current'])).trim()).toBe('main');
});

test('원격 추적 브랜치를 새 탭으로 연다', async () => {
  await fixture.run(['update-ref', 'refs/remotes/origin/feat/example', 'HEAD']);
  await run('--new', '--branch', 'origin/feat/example');
  url.searchParams.set('branch', 'origin/feat/example');
  expect(await orcaCalls()).toEqual([['tab', 'create', '--url', url.href, '--worktree', `path:${worktree}`]]);
});

test('브랜치가 없으면 탭을 열지 않는다', async () => {
  await expect(run('--branch', 'missing')).rejects.toMatchObject({ stderr: expect.stringContaining('브랜치를 찾을 수 없습니다') });
  await expect(orcaCalls()).rejects.toMatchObject({ code: 'ENOENT' });
});
