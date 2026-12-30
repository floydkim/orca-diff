import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import type { LineBlame, LineBlameTarget } from '../../../server/shared/types.ts';
import { getLineBlame } from '../api.ts';

const useBlameTarget = create<{ target: LineBlameTarget | null }>(() => ({ target: null }));

export function openLineBlame(target: LineBlameTarget) {
  useBlameTarget.setState({ target });
}

export function LineBlameDialog() {
  const target = useBlameTarget((state) => state.target);
  const dialog = useRef<HTMLDialogElement>(null);
  const [result, setResult] = useState<{ target: LineBlameTarget; data: LineBlame } | { target: LineBlameTarget; error: string }>();

  useEffect(() => {
    if (!target) return;
    let cancelled = false;
    dialog.current?.showModal();
    getLineBlame(target)
      .then((data) => { if (!cancelled) setResult({ target, data }); })
      .catch((error: Error) => { if (!cancelled) setResult({ target, error: error.message }); });
    return () => { cancelled = true; };
  }, [target]);

  if (!target) return null;
  const current = result?.target === target ? result : undefined;
  return (
    <dialog
      className="git-history-dialog"
      ref={dialog}
      aria-labelledby="line-blame-title"
      onClose={() => useBlameTarget.setState({ target: null })}
    >
      <h2 id="line-blame-title">Git Blame</h2>
      <div className="git-history-path">{target.path}:{target.line}</div>
      {!current ? <p role="status">줄 이력을 불러오는 중…</p> : 'error' in current ? (
        <p role="alert">{current.error}</p>
      ) : (
        <div className="git-history-list">
          {current.data.uncommitted && <p>커밋되지 않은 변경</p>}
          {current.data.commits.length === 0 ? <p>이전 커밋이 없습니다.</p> : (
            <ol>
              {current.data.commits.map(({ sha, subject, author, time }) => (
                <li key={sha}>
                  <div>{subject}</div>
                  <small><code title={sha}>{sha.slice(0, 7)}</code> · {author} · {new Date(time * 1000).toLocaleString('ko-KR')}</small>
                </li>
              ))}
            </ol>
          )}
          {current.data.truncated && <p>최근 {current.data.commits.length}개 변경을 표시합니다.</p>}
        </div>
      )}
      <form method="dialog" className="comment-actions"><button autoFocus>닫기</button></form>
    </dialog>
  );
}
