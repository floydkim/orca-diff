import { readFile } from 'node:fs/promises';
import { diffLines } from 'diff';
import type { LineBlame, LineBlameTarget } from '../shared/types.ts';
import { assertInside, BadRequest, listChanges, originalCommit } from './changes.ts';
import { git, gitOrNull } from './run.ts';

const MAX_COMMITS = 40;

function mapToHeadLine(before: string, after: string, line: number) {
  const chunks = diffLines(before, after, { stripTrailingCr: true, timeout: 200 });
  if (!chunks) throw new BadRequest('파일 변경이 커서 줄 이력을 조회할 수 없습니다.');
  let oldStart = 1;
  let newStart = 1;
  let removed = 0;
  for (const { count, added, removed: deletion } of chunks) {
    if (deletion) {
      removed = count;
      oldStart += count;
      continue;
    }
    if (line < newStart + count) {
      if (!added) {
        const mapped = oldStart + line - newStart;
        return { start: mapped, end: mapped, uncommitted: false };
      }
      return removed
        ? { start: oldStart - removed, end: oldStart - 1, uncommitted: true }
        : null;
    }
    newStart += count;
    if (!added) oldStart += count;
    removed = 0;
  }
  return null;
}

export async function readLineBlame(wt: string, { path, line, diff }: LineBlameTarget): Promise<LineBlame> {
  const absolutePath = assertInside(wt, path);
  let historyPath = path;
  let ref = 'HEAD';
  let start = line;
  let end = line;
  let uncommitted = false;
  if (diff?.source.kind === 'commits') {
    ref = diff.side === 'old' ? await originalCommit(wt, diff.source) : diff.source.to;
  } else if (!(diff?.source.kind === 'staged' && diff.side === 'old')) {
    const inIndex = diff && (diff.source.kind === 'staged' || diff.side === 'old');
    const contents = inIndex ? await git(wt, ['cat-file', 'blob', `:${path}`]) : await readFile(absolutePath, 'utf8');
    let head = await gitOrNull(wt, ['cat-file', 'blob', `HEAD:${path}`]);
    if (head === null) {
      const rename = (await listChanges(wt, { kind: 'staged' })).find(change => change.path === path && change.status === 'R');
      if (rename?.oldPath) {
        historyPath = rename.oldPath;
        head = await gitOrNull(wt, ['cat-file', 'blob', `HEAD:${historyPath}`]);
      }
    }
    if (head === null) return { uncommitted: true, commits: [], truncated: false };
    const mapped = mapToHeadLine(head, contents, line);
    if (!mapped) return { uncommitted: true, commits: [], truncated: false };
    ({ start, end, uncommitted } = mapped);
  }

  const log = await git(wt, [
    'log', '-M', '--no-patch', '-z', '--format=%H%x00%an%x00%at%x00%s', `--max-count=${MAX_COMMITS + 1}`,
    '-L', `${start},${end}:${historyPath}`, ref,
  ]);
  const fields = log.split('\0');
  const commits: LineBlame['commits'] = [];
  for (let i = 0; i + 3 < fields.length; i += 4) {
    const [sha, author, time, subject] = fields.slice(i, i + 4);
    commits.push({ sha, author, time: Number(time), subject });
  }
  return { uncommitted, commits: commits.slice(0, MAX_COMMITS), truncated: commits.length > MAX_COMMITS };
}
