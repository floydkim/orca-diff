import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import type { Change, FileHistoryPage, Source } from '../../../server/shared/types.ts';
import { getFileHistory } from '../api.ts';
import { useStore } from '../store.ts';

type Target = { path: string; ref: string };
const useHistoryTarget = create<{ target: Target | null }>(() => ({ target: null }));

export function openFileHistory(path: string, ref = 'HEAD') {
  useHistoryTarget.setState({ target: { path, ref } });
}

export function openChangeHistory(source: Source, change: Change) {
  if (source.kind === 'commits') openFileHistory(change.path, source.to);
  else openFileHistory(change.oldPath ?? change.path);
}

export function FileHistoryDialog() {
  const target = useHistoryTarget((state) => state.target);
  const dialog = useRef<HTMLDialogElement>(null);
  const openFile = useStore((state) => state.openFile);
  const openDiff = useStore((state) => state.openDiff);
  const [selectedShaList, setSelectedShaList] = useState<string[]>([]);
  const [result, setResult] = useState<{ target: Target; page: FileHistoryPage } | { target: Target; error: string }>();
  const [more, setMore] = useState<'loading' | { error: string } | null>(null);

  useEffect(() => {
    if (!target) return;
    let cancelled = false;
    dialog.current?.showModal();
    getFileHistory(target.path, target.ref)
      .then((page) => { if (!cancelled) setResult({ target, page }); })
      .catch((error: Error) => { if (!cancelled) setResult({ target, error: error.message }); });
    return () => { cancelled = true; };
  }, [target]);

  if (!target) return null;
  const current = result?.target === target ? result : undefined;
  const entryList = current && 'page' in current ? current.page.entries : [];
  const next = current && 'page' in current ? current.page.next : null;
  const selectedEntryList = entryList.filter((entry) => selectedShaList.includes(entry.sha));
  const canCompare = selectedEntryList.length === 2;
  return (
    <dialog
      className="git-history-dialog"
      ref={dialog}
      aria-labelledby="file-history-title"
      onClose={() => {
        setSelectedShaList([]);
        setMore(null);
        useHistoryTarget.setState({ target: null });
      }}
    >
      <h2 id="file-history-title">파일 이력</h2>
      <div className="git-history-path">{target.path}</div>
      {!current ? <p role="status">파일 이력을 불러오는 중…</p> : 'error' in current ? (
        <p role="alert">{current.error}</p>
      ) : entryList.length === 0 && !next ? <p>파일을 변경한 커밋이 없습니다.</p> : (
        <div className="git-history-list file-history-list">
          <ol>
            {entryList.map(({ sha, subject, author, time, path, deleted }) => {
              const details = (
                <>
                  <div>{subject || '(제목 없는 커밋)'}</div>
                  <small><code title={sha}>{sha.slice(0, 7)}</code> · {author} · {new Date(time * 1000).toLocaleString('ko-KR')}</small>
                  {path !== target.path && <small className="git-history-path">{path}</small>}
                </>
              );
              return (
                <li key={sha}>
                  {!deleted && (
                    <input
                      type="checkbox"
                      aria-label={`비교할 커밋 ${sha.slice(0, 7)}`}
                      checked={selectedShaList.includes(sha)}
                      disabled={canCompare && !selectedShaList.includes(sha)}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setSelectedShaList((ids) => checked ? [...ids, sha] : ids.filter((id) => id !== sha));
                      }}
                    />
                  )}
                  {deleted ? <div>{details}<small className="git-history-path">이 커밋에서 파일 삭제</small></div> : (
                    <button onClick={() => {
                      openFile(path, undefined, sha);
                      dialog.current?.close();
                    }}>{details}</button>
                  )}
                </li>
              );
            })}
          </ol>
          {more && more !== 'loading' && <p role="alert">{more.error}</p>}
          {next && (
            <button type="button" className="file-history-more" disabled={more === 'loading'} onClick={async () => {
              setMore('loading');
              try {
                const page = await getFileHistory(target.path, next.ref, next.offset);
                if (useHistoryTarget.getState().target !== target) return;
                setResult({ target, page: { entries: [...entryList, ...page.entries], next: page.next } });
                setMore(null);
              } catch (error) {
                if (useHistoryTarget.getState().target === target) setMore({ error: (error as Error).message });
              }
            }}>{more === 'loading' ? '이전 이력을 불러오는 중…' : '이전 이력 더 보기'}</button>
          )}
        </div>
      )}
      <form method="dialog" className="comment-actions">
        <button type="button" className="primary" disabled={!canCompare} onClick={() => {
          const [newer, older] = selectedEntryList;
          const source: Source = { kind: 'commits', from: older.sha, to: newer.sha, compareSnapshots: true };
          const change: Change = older.path === newer.path
            ? { path: newer.path, status: 'M', binary: false }
            : { path: newer.path, oldPath: older.path, status: 'R', binary: false };
          openDiff(source, change);
          dialog.current?.close();
        }}>선택한 커밋 비교 ({selectedShaList.length}/2)</button>
        <button autoFocus>닫기</button>
      </form>
    </dialog>
  );
}
