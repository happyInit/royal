// AWS through the person's IAM Identity Center sign-in (`aws sso login`). The
// official SDK reads, and when needed refreshes, the sign-in the aws tool
// keeps; Royal hands the token to the two list calls (the accounts, and the
// roles in each) and drops it. Nothing is stored, and no log or error text
// carries it. Account numbers stay inside Royal as keys and are never shown.
import { paginateListAccountRoles, paginateListAccounts, SSOClient } from '@aws-sdk/client-sso';
import { fromSso } from '@aws-sdk/token-providers';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export interface SsoLogin {
  session: string;
  startUrl: string;
  // The host of the sign-in page, to tell sign-ins apart.
  host: string;
  region: string;
  // A profile that uses this sign-in: the SDK finds the sign-in through it.
  profile: string;
}

export interface SsoAccount {
  id: string;
  name: string;
  roles: string[];
}

// The sign-ins in the aws tool's config file, each with a profile that uses
// it. Only section names and the sso keys are read.
export function ssoLogins(): SsoLogin[] {
  const file = process.env.AWS_CONFIG_FILE || path.join(os.homedir(), '.aws', 'config');
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const sessions = new Map<string, { url?: string; region?: string }>();
  const users = new Map<string, string>();
  let section: { kind: 'session' | 'profile'; name: string } | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const head = /^\[\s*(.+?)\s*\]$/.exec(line);
    if (head) {
      const h = head[1]!;
      if (h.startsWith('sso-session ')) {
        section = { kind: 'session', name: h.slice('sso-session '.length).trim() };
        if (!sessions.has(section.name)) sessions.set(section.name, {});
      } else if (h === 'default') section = { kind: 'profile', name: 'default' };
      else if (h.startsWith('profile ')) section = { kind: 'profile', name: h.slice('profile '.length).trim() };
      else section = null;
      continue;
    }
    const kv = /^([A-Za-z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (!kv || !section) continue;
    const key = kv[1]!;
    const value = kv[2]!.trim();
    if (section.kind === 'session') {
      const s = sessions.get(section.name)!;
      if (key === 'sso_start_url') s.url = value;
      if (key === 'sso_region') s.region = value;
    } else if (key === 'sso_session' && !users.has(value)) users.set(value, section.name);
  }
  const logins: SsoLogin[] = [];
  for (const [session, s] of sessions) {
    const profile = users.get(session);
    if (!profile || !s.url || !s.region) continue;
    let host = s.url;
    try {
      host = new URL(s.url).host;
    } catch {
      // Not a URL: shown as written.
    }
    logins.push({ session, startUrl: s.url, host, region: s.region, profile });
  }
  return logins;
}

// The accounts the sign-in reaches and the roles in each. Without a valid
// sign-in the error says only "signed out"; other failures give only their kind.
// Whether a sign-in works now, for the login list: the SDK reads (and, when
// it can, refreshes) the sign-in the aws tool keeps, and one page of the
// account list is asked for with it. Nothing of the answer is kept.
export async function ssoSignedIn(login: SsoLogin): Promise<'ok' | 'out' | 'unknown'> {
  let accessToken: string;
  try {
    accessToken = (await fromSso({ profile: login.profile })()).token;
  } catch {
    return 'out';
  }
  const client = new SSOClient({ region: login.region });
  try {
    for await (const page of paginateListAccounts({ client, pageSize: 1 }, { accessToken })) {
      void page;
      break;
    }
    return 'ok';
  } catch (e) {
    return (e as Error).name === 'UnauthorizedException' ? 'out' : 'unknown';
  } finally {
    client.destroy();
  }
}

export async function listSsoAccounts(login: SsoLogin): Promise<SsoAccount[]> {
  let accessToken: string;
  try {
    accessToken = (await fromSso({ profile: login.profile })()).token;
  } catch {
    throw new Error('signed out');
  }
  const client = new SSOClient({ region: login.region });
  try {
    const accounts: SsoAccount[] = [];
    for await (const page of paginateListAccounts({ client, pageSize: 100 }, { accessToken })) {
      for (const a of page.accountList ?? []) if (a.accountId) accounts.push({ id: a.accountId, name: a.accountName || '(이름 없음)', roles: [] });
    }
    for (const a of accounts) {
      for await (const page of paginateListAccountRoles({ client, pageSize: 100 }, { accessToken, accountId: a.id })) {
        for (const r of page.roleList ?? []) if (r.roleName) a.roles.push(r.roleName);
      }
      a.roles.sort((x, y) => x.localeCompare(y));
    }
    return accounts.sort((x, y) => x.name.localeCompare(y.name));
  } catch (e) {
    const kind = (e as Error).name;
    throw new Error(kind === 'UnauthorizedException' ? 'signed out' : `aws ${kind}`);
  } finally {
    client.destroy();
  }
}
