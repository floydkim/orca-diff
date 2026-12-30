// 서버와 웹이 함께 쓰는 타입
export type Source =
  | { kind: 'unstaged' }
  | { kind: 'staged' }
  | { kind: 'commits'; from: string; to: string; compareSnapshots?: true }; // 단일 커밋이면 from === to

export type ChangeStatus = 'A' | 'M' | 'D' | 'R';

export interface Change {
  path: string;
  oldPath?: string;
  status: ChangeStatus;
  binary: boolean;
}

export interface Commit {
  sha: string;
  subject: string;
  body: string;
  author: string;
  email: string;
  time: number; // epoch sec
}

export interface LineBlameTarget {
  path: string;
  line: number;
  diff?: { source: Source; side: 'old' | 'new' };
}

export interface LineBlame {
  uncommitted: boolean;
  commits: Omit<Commit, 'body' | 'email'>[];
  truncated: boolean;
}

export interface FileHistoryEntry extends Omit<Commit, 'body' | 'email'> {
  path: string;
  deleted: boolean;
}

export interface FileHistoryPage {
  entries: FileHistoryEntry[];
  next: { ref: string; offset: number } | null;
}

export interface FilePair {
  image?: boolean;
  original: string;
  modified: string;
  tooLarge: boolean;
  binary: boolean;
}

export interface Location {
  isImport?: boolean;
  path: string; // 워크트리 기준 상대 경로
  line: number;
  column: number;
  preview: string;
}

export interface Terminal {
  handle: string;
  title: string;
}
