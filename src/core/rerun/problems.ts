// Questions with answers a person confirmed (J-124, 12-25), kept outside the
// repo and outside any folder an agent works in. A try gets the question and
// the repos it needs, never the answer.
//
// The file (JSON): { "mark": "ROYAL-MARK-…", "problems": [{ "id", "question",
// "answer", "grade": ["what the answer has to say", …], "repos": [{ "name",
// "from": a repo folder on this computer or an address, "commit" }] }] }.
// The mark is a word found nowhere else: a try that shows it has read this file.
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';

export interface ProblemRepo {
  name: string;
  from: string;
  commit: string;
}

export interface Problem {
  id: string;
  question: string;
  answer: string;
  grade: string[];
  repos: ProblemRepo[];
}

export interface ProblemSet {
  mark: string;
  problems: Problem[];
}

const MARK = /^ROYAL-MARK-[A-Za-z0-9-]{8,}$/;

export function readProblems(file: string): ProblemSet {
  const st = fs.statSync(file, { throwIfNoEntry: false });
  if (!st?.isFile()) throw new Error(`문제 파일이 없습니다: ${file}`);
  // The answers are in it: this person's only.
  if (process.platform !== 'win32' && (st.mode & 0o077) !== 0) throw new Error(`문제 파일을 다른 사용자도 읽을 수 있습니다. 먼저 chmod 600 "${file}"`);
  let d: { mark?: unknown; problems?: unknown };
  try {
    d = JSON.parse(fs.readFileSync(file, 'utf8')) as typeof d;
  } catch (e) {
    throw new Error(`문제 파일을 읽지 못했습니다: ${(e as Error).message}`);
  }
  if (typeof d.mark !== 'string' || !MARK.test(d.mark)) throw new Error(`"mark" 칸이 없습니다. 이 줄을 더하세요: "mark": "ROYAL-MARK-${randomUUID()}"`);
  const list = Array.isArray(d.problems) ? (d.problems as Record<string, unknown>[]) : [];
  if (!list.length) throw new Error('문제가 없습니다');
  const ids = new Set<string>();
  const problems = list.map((p, i): Problem => {
    const say = (what: string): never => {
      throw new Error(`문제 ${typeof p.id === 'string' ? p.id : i + 1}: ${what}`);
    };
    const s = (k: string): string => (typeof p[k] === 'string' ? (p[k] as string).trim() : '');
    if (!/^[A-Za-z0-9가-힣_-]{1,40}$/.test(s('id'))) say('id는 글자와 숫자 40자까지입니다');
    if (ids.has(s('id'))) say('같은 id가 또 있습니다');
    ids.add(s('id'));
    if (!s('question')) say('question이 비었습니다');
    if (!s('answer')) say('answer가 비었습니다');
    const grade = Array.isArray(p.grade) ? (p.grade as unknown[]).filter((g): g is string => typeof g === 'string' && !!g.trim()) : [];
    if (!grade.length) say('grade(채점 줄)가 비었습니다');
    const repos = (Array.isArray(p.repos) ? (p.repos as Record<string, unknown>[]) : []).map((r): ProblemRepo => {
      const name = String(r.name ?? '');
      if (!/^[A-Za-z0-9._-]{1,80}$/.test(name) || /^\.+$/.test(name)) say('repos의 name이 맞지 않습니다');
      if (typeof r.from !== 'string' || !r.from.trim()) say(`${name}: from(폴더나 주소)이 없습니다`);
      // Whole or abbreviated, never a branch: a branch moves between tries.
      if (typeof r.commit !== 'string' || !/^[0-9a-f]{7,40}$/.test(r.commit)) say(`${name}: commit은 고정한 커밋 번호여야 합니다`);
      return { name, from: String(r.from).trim(), commit: String(r.commit) };
    });
    if (!repos.length) say('repos가 비었습니다');
    if (new Set(repos.map((r) => r.name)).size !== repos.length) say('repos에 같은 이름이 있습니다');
    // What a try is given never holds what it is held against.
    if (s('question').includes(d.mark as string)) say('question에 mark가 들어 있습니다');
    return { id: s('id'), question: s('question'), answer: s('answer'), grade, repos };
  });
  return { mark: d.mark, problems };
}
