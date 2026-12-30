import { lstat, readFile, realpath } from 'node:fs/promises';
import { extname, isAbsolute, join, normalize, sep } from 'node:path';
import type { Change, ChangeStatus, FileHistoryPage, FilePair, Source } from '../shared/types.ts';
import { git, gitBytes, gitOrNull } from './run.ts';

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const MAX_BYTES = 1024 * 1024;

const imageTypes = new Map(Object.entries({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.bmp': 'image/bmp', '.ico': 'image/x-icon' }));

export class BadRequest extends Error {}

// rel이 wt 안쪽 상대경로인지 확인하고 절대경로를 반환한다
export function assertInside(wt: string, rel: string): string {
  if (isAbsolute(rel)) throw new BadRequest(`절대경로는 허용되지 않습니다: ${rel}`);
  const root = normalize(wt);
  const abs = normalize(join(root, rel));
  if (abs !== root && !abs.startsWith(root.endsWith(sep) ? root : root + sep)) {
    throw new BadRequest(`워크트리 밖 경로입니다: ${rel}`);
  }
  return abs;
}

async function parentOf(wt: string, sha: string): Promise<string> {
  const parent = await gitOrNull(wt, ['rev-parse', '--verify', '--quiet', `${sha}^`]);
  return parent?.trim() || EMPTY_TREE;
}

export function originalCommit(wt: string, source: Extract<Source, { kind: 'commits' }>): string | Promise<string> {
  return source.compareSnapshots ? source.from : parentOf(wt, source.from);
}

// diff 계열 명령에 넘길 범위 인자
async function diffArgs(wt: string, source: Source): Promise<string[]> {
  if (source.kind === 'unstaged') return [];
  if (source.kind === 'staged') return ['--cached'];
  return [await originalCommit(wt, source), source.to];
}

function parseNameStatus(out: string): Omit<Change, 'binary'>[] {
  const parts = out.split('\0');
  const result: Omit<Change, 'binary'>[] = [];
  for (let i = 0; i < parts.length - 1; ) {
    const code = parts[i++];
    if (!code) continue;
    const letter = code[0];
    if (letter === 'R' || letter === 'C') {
      const oldPath = parts[i++];
      const path = parts[i++];
      // 복사(C)는 새 파일 추가로 취급한다
      result.push(letter === 'R' ? { path, oldPath, status: 'R' } : { path, status: 'A' });
    } else {
      const path = parts[i++];
      const status: ChangeStatus = letter === 'A' || letter === 'D' ? letter : 'M';
      result.push({ path, status });
    }
  }
  return result;
}

// numstat -z에서 바이너리('-\t-') 경로 집합을 만든다
function parseBinaryPaths(out: string): Set<string> {
  const parts = out.split('\0');
  const binary = new Set<string>();
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i];
    if (!rec) continue;
    const [added, deleted, path] = rec.split('\t');
    const isBinary = added === '-' && deleted === '-';
    if (path === '') {
      // 이름 변경: 다음 두 토큰이 old, new
      const newPath = parts[i + 2];
      i += 2;
      if (isBinary) binary.add(newPath);
    } else if (isBinary) {
      binary.add(path);
    }
  }
  return binary;
}

function looksBinary(buf: Buffer): boolean {
  return buf.subarray(0, 8000).includes(0);
}

export async function listChanges(wt: string, source: Source): Promise<Change[]> {
  const range = await diffArgs(wt, source);
  const [nameStatus, numstat] = await Promise.all([
    git(wt, ['diff', '--name-status', '-z', '-M', ...range]),
    git(wt, ['diff', '--numstat', '-z', '-M', ...range]),
  ]);
  const binary = parseBinaryPaths(numstat);
  const changes: Change[] = parseNameStatus(nameStatus).map((c) => ({ ...c, binary: binary.has(c.path) }));

  if (source.kind === 'unstaged') {
    const untracked = (await git(wt, ['ls-files', '--others', '--exclude-standard', '-z'])).split('\0').filter(Boolean);
    const extra = await Promise.all(
      untracked.map(async (path): Promise<Change> => {
        const buf = await readFile(join(wt, path)).catch(() => Buffer.alloc(0));
        return { path, status: 'A', binary: looksBinary(buf) };
      }),
    );
    changes.push(...extra);
  }
  return changes;
}

async function readBlob(wt: string, spec: string): Promise<string> {
  return (await gitOrNull(wt, ['cat-file', 'blob', spec])) ?? '';
}

const FILE_HISTORY_PAGE_SIZE = 20;

export async function listFileHistory(wt: string, path: string, ref: string, offset = 0): Promise<FileHistoryPage> {
  if (!path) throw new BadRequest('파일 경로가 필요합니다');
  assertInside(wt, path);
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(offset + FILE_HISTORY_PAGE_SIZE + 1)) {
    throw new BadRequest('잘못된 파일 이력 위치입니다');
  }
  const commit = ref === 'HEAD' ? (await gitOrNull(wt, ['rev-parse', '--verify', '--quiet', 'HEAD']))?.trim() : ref;
  if (!commit) return { entries: [], next: null };
  const end = offset + FILE_HISTORY_PAGE_SIZE;
  // --skip은 --follow의 이름 변경 추적을 건너뛸 수 있으므로 같은 커밋부터 읽고 필요한 구간을 반환합니다.
  const log = await git(wt, [
    '--literal-pathspecs', 'log', '--follow', '-M', '-z', '--name-status',
    `--max-count=${end + 1}`, '--format=%H%x00%an%x00%at%x00%s', '--end-of-options', commit, '--', path,
  ]);
  const fields = log.split('\0');
  const entries: FileHistoryPage['entries'] = [];
  let count = 0;
  for (let i = 0; i < fields.length - 1;) {
    const index = count++;
    const [sha, author, time, subject] = fields.slice(i, i + 4);
    i += 4;
    // --follow는 한 경로를 추적하며 이름 변경 레코드에는 이전 경로와 새 경로가 차례로 들어갑니다.
    if (!fields[i].startsWith('\n')) continue;
    const status = fields[i++].trim()[0];
    if (status === 'R' || status === 'C') i++;
    const historyPath = fields[i++];
    if (index >= offset && index < end) entries.push({ sha, author, time: Number(time), subject, path: historyPath, deleted: status === 'D' });
  }
  return { entries, next: count > end ? { ref: commit, offset: end } : null };
}

export async function readFileSnapshot(wt: string, path: string, sha: string): Promise<string> {
  if (!path) throw new BadRequest('파일 경로가 필요합니다');
  assertInside(wt, path);
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) throw new BadRequest('잘못된 커밋 해시입니다');
  const spec = `${sha}:${path}`;
  const size = await gitOrNull(wt, ['cat-file', '-s', spec]);
  if (size === null) throw new BadRequest('이 커밋에 파일이 없습니다');
  if (Number(size) > MAX_BYTES) throw new BadRequest('1 MiB를 넘는 파일은 표시할 수 없습니다');
  const bytes = await gitBytes(wt, ['cat-file', 'blob', spec]);
  if (looksBinary(bytes)) throw new BadRequest('바이너리 파일은 코드로 표시할 수 없습니다');
  return bytes.toString('utf8');
}

export async function readFilePair(wt: string, source: Source, change: Change): Promise<FilePair> {
  const mime = imageTypes.get(extname(change.path).toLowerCase());
  if (mime) {
    const limit = 12 * MAX_BYTES;
    const read = async (spec: string | null) => {
      if (spec !== null) {
        if (Number(await git(wt, ['cat-file', '-s', spec])) > limit) return null;
        return gitBytes(wt, ['cat-file', 'blob', spec], { maxBuffer: limit });
      }
      const path = assertInside(wt, change.path);
      if (!(await realpath(path)).startsWith((await realpath(wt)) + sep)) throw new BadRequest('워크트리 밖 이미지입니다');
      const stat = await lstat(path);
      if (!stat.isFile()) throw new BadRequest('일반 이미지 파일만 표시합니다');
      return stat.size > limit ? null : readFile(path);
    };
    const oldPath = change.oldPath ?? change.path;
    const original = change.status === 'A' ? undefined : await read(source.kind === 'commits'
      ? `${await originalCommit(wt, source)}:${oldPath}` : source.kind === 'staged' ? `HEAD:${oldPath}` : `:${oldPath}`);
    const modified = change.status === 'D' ? undefined : await read(source.kind === 'unstaged'
      ? null : source.kind === 'staged' ? `:${change.path}` : `${source.to}:${change.path}`);
    const url = (bytes: Buffer | null | undefined) => bytes ? `data:${mime};base64,${bytes.toString('base64')}` : '';
    return { original: url(original), modified: url(modified), image: true, tooLarge: original === null || modified === null, binary: true };
  }
  if (change.binary) return { original: '', modified: '', tooLarge: false, binary: true };
  const oldPath = change.oldPath ?? change.path;
  const hasOriginal = change.status !== 'A';
  const hasModified = change.status !== 'D';

  let original = '';
  let modified = '';
  if (source.kind === 'unstaged') {
    if (hasOriginal) original = await readBlob(wt, `:${oldPath}`);
    if (hasModified) modified = await readFile(assertInside(wt, change.path), 'utf8').catch(() => '');
  } else if (source.kind === 'staged') {
    if (hasOriginal) original = await readBlob(wt, `HEAD:${oldPath}`);
    if (hasModified) modified = await readBlob(wt, `:${change.path}`);
  } else {
    if (hasOriginal) original = await readBlob(wt, `${await originalCommit(wt, source)}:${oldPath}`);
    if (hasModified) modified = await readBlob(wt, `${source.to}:${change.path}`);
  }

  if (source.kind === 'commits' && source.compareSnapshots && (original.includes('\0') || modified.includes('\0'))) {
    return { original: '', modified: '', tooLarge: false, binary: true };
  }
  if (Buffer.byteLength(original) > MAX_BYTES || Buffer.byteLength(modified) > MAX_BYTES) {
    return { original: '', modified: '', tooLarge: true, binary: false };
  }
  return { original, modified, tooLarge: false, binary: false };
}

const MAX_PATCH_BYTES = 2 * 1024 * 1024;

// 1 MiB를 넘는 파일은 양쪽 전체 대신 변경된 부분(git diff 패치)만 보여준다
export async function readPatch(wt: string, source: Source, change: Change): Promise<{ patch: string; truncated: boolean }> {
  const paths = change.oldPath ? [change.oldPath, change.path] : [change.path];
  const args = source.kind === 'commits' && source.compareSnapshots
    ? [`${source.from}:${change.oldPath ?? change.path}`, `${source.to}:${change.path}`]
    : ['-M', ...(await diffArgs(wt, source)), '--', ...paths];
  const out = await git(wt, ['diff', '--no-color', '--no-ext-diff', ...args]);
  if (Buffer.byteLength(out) <= MAX_PATCH_BYTES) return { patch: out, truncated: false };
  return { patch: Buffer.from(out).subarray(0, MAX_PATCH_BYTES).toString('utf8'), truncated: true };
}
