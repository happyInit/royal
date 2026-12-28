// What the core and the screen know of the cleaning of a board's folder
// (clean.ts): the mark in the folder, and what a run says when it is over.

// The mark in a board's folder (folders.ts): which Royal made it, for which board, opened when.
export interface FolderMark {
  royal: string;
  board: number;
  opened: string;
}
export const MARK = '.royal-board.json';

export interface Cleaned {
  // going: under way, or cut off (the next start goes on with it).
  state: 'going' | 'done' | 'failed';
  at: string;
  // Copies of repositories and folders of packages deleted, and the size of what was in them.
  repos: number;
  packages: number;
  bytes: number;
  // The copies of repositories that stay (by their path in the folder), and what is left in it in all.
  left: { path: string; why: Why }[];
  rest: number;
  // Something was in use, could not be deleted or could not be asked about: the next start tries once more.
  again: boolean;
  // Nothing but Royal's mark was left: the folder went too.
  gone: boolean;
  error?: string;
  // The file that says which copies went and who has them (the core's: boards.ts).
  list?: string;
  // A look only: the copies of repositories that would go.
  goes?: string[];
  // The folder for trials, which goes whole (clean-trial.ts). busy: nothing was
  // cleaned yet, and it is looked at again later. why: something in it is in
  // use, a disk is mounted in it, there is no room to save its commits, or it
  // could not be done (error). free: what the disk had free before it went and after, not its size:
  // files copied by cloning share their place on the disk, and going through
  // them all takes longer than deleting them. kept: the files with commits that
  // were nowhere else, in keep; lost: the repositories whose could not be
  // saved, by name in a file there, or in unnamed when that could not be
  // written. stuck: something of it could not be deleted. stays: how many
  // things one outside leans on, which stay in it (its repositories are in left).
  trial?: { state: 'busy' | 'gone'; why?: 'use' | 'disk' | 'room' | 'error'; free?: [number, number]; kept?: number; lost?: number; keep?: string; unnamed?: string[]; stuck?: true; stays?: number };
}

export const NOT_YET: Omit<Cleaned, 'state' | 'at'> = { repos: 0, packages: 0, bytes: 0, left: [], rest: 0, again: false, gone: false };

// In the board's folder: what is set aside to be looked at a last time, and what goes (clean.ts).
export const ASIDE = '.royal-aside';
export const GONE = '.royal-gone';
// And the folder for trials as it goes: apart, since what is in it is not measured.
export const TRIAL_GONE = '.royal-trial-gone';

// Why a copy stays.
export type Why =
  // Files changed, or new ones, not committed.
  | 'changed'
  | 'new'
  | 'stash'
  // Its remote does not have every commit and tag of it.
  | 'unpushed'
  // Nowhere it could be had from again: no remote, or one on this computer or its own network.
  | 'noremote'
  // Its remote could not be asked.
  | 'silent'
  // Files git ignores that are no packages (a build's output, a local setting).
  | 'ignored'
  // git was told to say nothing of changes in some files, or keeps them in another form than they are.
  | 'hidden'
  // Something is in its git folder alone: a hook, a patch, a rebase under way.
  | 'gitonly'
  // Worktrees of it stand outside the folder, or git does not know where.
  | 'worktrees'
  // One that stays has it as its remote, borrows its objects or is its worktree.
  | 'leaned'
  // It has no work tree (a mirror, or one that copies push to): not looked into.
  | 'bare'
  | 'busy'
  | 'cannot'
  // git did not answer, or it holds what is not looked into (submodules, a repository inside).
  | 'unknown';
