// The sign-ins under way (J-166, 12-29, the person: one press on 모두 로그인, and
// the rest goes on behind). Each runs in a terminal tab that stays out of
// sight, since what it needs from the person is in the browser it opens. Its
// row says that it is under way, with 보기 to look at the tab. The tab comes up
// by itself when the sign-in did not work, or has not ended in two minutes, and
// goes by itself when it worked. One whose words have to be read (GitHub's
// gives a code to copy, and waits for Enter) is up from the start.
import type { TerminalKind } from '../core/types';
import { changed } from './state';
import { closeTab, lookedAt, openAside, showTab, tabOpen } from './terminals';

const SHOW_AFTER = 120_000;

// By what is signed in (a login list row's id, or agent:<id>): its tab.
const under = new Map<string, string>();

export const signingIn = (key: string): boolean => under.has(key);

// 보기: the person looks at the tab, so it stays when it is over.
export function lookAtSignIn(key: string): void {
  const tab = under.get(key);
  if (tab) showTab(tab, true);
}

export interface SignIn {
  kind: TerminalKind;
  title: string;
  plugin?: string;
  cwd?: string;
  login?: string;
  // Its words have to be read: in sight from the start.
  up?: boolean;
  // Asked once it has ended: whether it is signed in now. code: null when its
  // tab was closed first (it may have been approved in the browser all the same).
  worked: (code: number | null) => Promise<boolean>;
}

// Whether it is signed in after. Pressed again while it is under way: that one
// ends, and it starts anew (the browser's page may have been closed); null: it
// was, and the later one says.
export async function signIn(key: string, o: SignIn): Promise<boolean | null> {
  const had = under.get(key);
  under.delete(key);
  if (had) void closeTab(had, false);
  const t = openAside(o.kind, o.plugin ?? '', o.title, o.cwd ?? '', o.login);
  under.set(key, t.id);
  if (o.up) showTab(t.id, true);
  changed();
  const late = setTimeout(() => showTab(t.id, false), SHOW_AFTER);
  const code = await t.done;
  clearTimeout(late);
  if (under.get(key) !== t.id) return null;
  const worked = await o.worked(code).catch(() => false);
  if (under.get(key) !== t.id) return null;
  under.delete(key);
  // Closed by the person: nothing left to show.
  if (tabOpen(t.id)) {
    if (!worked) showTab(t.id, false);
    else if (!lookedAt(t.id)) void closeTab(t.id, false);
  }
  changed();
  return worked;
}
