// Addresses of places as a person gives them (typed, pasted or dropped): a
// folder on this computer, or a repo on another computer.
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

// user@host:path, the short form git and ssh use.
const SCP = /^([\w.-]+)@([\w.-]+):(?!\/\/)(.+)$/;
const WITH_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

export function unquote(address: string): string {
  return address.trim().replace(/^(["'])(.*)\1$/s, '$2').trim();
}

export function looksRemote(address: string): boolean {
  const s = unquote(address);
  return (WITH_SCHEME.test(s) && !/^file:\/\//i.test(s)) || SCP.test(s);
}

// A folder on this computer: "~/x", a path from the home folder, an absolute
// path or a file:// address.
export function localPath(address: string): string {
  let s = unquote(address);
  if (looksRemote(s)) throw new Error('not a local folder: a remote address');
  if (/^file:\/\//i.test(s)) {
    try {
      s = fileURLToPath(s);
    } catch {
      throw new Error(`not a folder: ${s}`);
    }
  }
  if (s === '~' || s.startsWith('~/')) s = path.join(os.homedir(), s.slice(1));
  return path.resolve(os.homedir(), s);
}

export interface RemoteAddress {
  // What git is given.
  url: string;
  host: string;
  // The repo's path on the host, without ".git" (for example owner/name).
  repoPath: string;
  name: string;
}

// A repo on another computer: https, ssh, git or user@host:path. Sign-in
// details in the address are refused: git signs in on its own (for example
// through a credential helper), and Royal never takes or keeps credentials.
export function parseRemote(address: string): RemoteAddress {
  const s = unquote(address);
  let host: string;
  let repoPath: string;
  let url: string;
  const scp = SCP.exec(s);
  if (scp) {
    host = scp[2]!;
    repoPath = scp[3]!;
    url = s;
  } else {
    let u: URL;
    try {
      u = new URL(s);
    } catch {
      throw new Error('not a repo address');
    }
    if (!['https:', 'http:', 'ssh:', 'git:'].includes(u.protocol)) throw new Error('not a repo address');
    if (u.password || ((u.protocol === 'https:' || u.protocol === 'http:') && u.username)) throw new Error('credentials in address');
    if (u.search) throw new Error('not a repo address');
    host = u.host;
    repoPath = decodeURIComponent(u.pathname);
    // A page inside a repo on GitHub (…/tree/main/dir): the repo itself. An
    // account or organization page (one name) is not a repo.
    if (u.hostname.toLowerCase() === 'github.com') {
      const names = repoPath.split('/').filter(Boolean);
      if (names.length < 2) throw new Error('an account page, not a repo address');
      repoPath = names.slice(0, 2).join('/');
    }
    u.hash = '';
    u.pathname = `/${repoPath.replace(/^\/+/, '')}`;
    url = u.toString().replace(/\/+$/, '');
  }
  repoPath = repoPath.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
  const segs = repoPath.split('/');
  if (!repoPath || segs.some((x) => x === '.' || x === '..' || !/^[\w.@~+-]+$/.test(x))) throw new Error('not a repo address');
  return { url, host: host.toLowerCase(), repoPath, name: segs[segs.length - 1]! };
}

// One repo under any of its addresses (https or ssh, with or without ".git").
export function repoIdentity(address: string): string | null {
  try {
    const r = parseRemote(address);
    return `${r.host.replace(/:\d+$/, '')}/${r.repoPath}`.toLowerCase();
  } catch {
    return null;
  }
}
