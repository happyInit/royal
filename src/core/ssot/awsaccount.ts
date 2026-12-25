// The third source part: an AWS account, reached through the person's IAM
// Identity Center sign-in with the role they picked. The official SDK gets the
// role's temporary credentials (fromSSO) and keeps them in memory only; Royal
// hands the SDK's credential function to the Resource Explorer client and
// never calls it itself. Only list calls are made (indexes and resources), so
// names and kinds come back, never values. Where Resource Explorer is off, the
// account or Region is reported as not seen; Royal does not turn it on. What
// was not seen is not gone: the list says what it missed (12-25: a refresh
// while signed out took every account for empty).
// Account numbers stay in the address and in item locators, never in a name or
// a reason.
import { paginateListIndexes, paginateListResources, ResourceExplorer2Client } from '@aws-sdk/client-resource-explorer-2';
import { fromSSO } from '@aws-sdk/credential-provider-sso';
import { ssoLogins, type SsoLogin } from './aws';
import type { ItemRules, SourceItem, SourceList, SourcePart, SourcePlugin } from './types';

const PREFIX = 'aws-sso:';

// aws-sso:<sign-in>/<account>/<role>
export const awsAddress = (session: string, account: string, role: string): string => `${PREFIX}${session}/${account}/${role}`;

function parse(address: string): { session: string; account: string; role: string } {
  const [session, account, role] = address.slice(PREFIX.length).split('/');
  if (!address.startsWith(PREFIX) || !session || !account || !role || !/^\d+$/.test(account)) throw new Error('not an AWS account address');
  return { session, account, role };
}

// What a failure was, by its kind only: a message could carry an ARN.
function why(e: unknown): string {
  const kind = (e as Error).name;
  if (kind === 'AccessDeniedException' || kind === 'ForbiddenException') return '못 봄: 이 역할로는 볼 권한이 없음';
  if (kind === 'UnauthorizedException' || kind === 'CredentialsProviderError') return '못 봄: AWS 로그인이 풀림';
  if (kind === 'ResourceNotFoundException') return '못 봄: 기본 보기가 없음';
  if (kind === 'ThrottlingException' || kind === 'TooManyRequestsException') return '못 봄: 요청이 너무 많음';
  return `못 봄: ${kind}`;
}

// Places that hold secret values: only their names are kept (J-37), and no value call is made.
const SECRET_TYPES = new Set(['ssm:parameter', 'secretsmanager:secret']);

// What belongs to no Region is listed by one of the Regions, not known which: a Region missed may have held it.
const GLOBAL = 'global';

// The resource part of an ARN (after the account field), e.g. "instance/i-0abc" or "bucket-name".
const nameOf = (arn: string): string => arn.split(':').slice(5).join(':') || arn;

export class AwsAccountSource implements SourcePlugin {
  readonly kind = 'aws';
  readonly label = 'AWS 계정';
  readonly partLabel = '리전';

  // The account's name as the sign-in last listed it.
  constructor(private readonly nameOfAccount: (session: string, account: string) => string | undefined) {}

  claims(address: string): boolean {
    return address.startsWith(PREFIX);
  }

  private login(session: string): SsoLogin {
    const l = ssoLogins().find((x) => x.session === session);
    if (!l) throw new Error('unknown AWS sign-in');
    return l;
  }

  async open(address: string): Promise<{ location: string; name: string }> {
    const a = parse(address);
    this.login(a.session);
    return { location: address, name: this.nameOfAccount(a.session, a.account) ?? 'AWS 계정' };
  }

  // One account is one source, whatever role it is read with.
  async identity(location: string): Promise<string | null> {
    return `aws/${parse(location).account}`;
  }

  // Always listed in full.
  async changes(): Promise<null> {
    return null;
  }

  async list(location: string, _rules: ItemRules): Promise<SourceList> {
    const a = parse(location);
    const login = this.login(a.session);
    const credentials = fromSSO({ profile: login.profile, ssoSession: login.session, ssoStartUrl: login.startUrl, ssoRegion: login.region, ssoAccountId: a.account, ssoRoleName: a.role });
    const clients = new Map<string, ResourceExplorer2Client>();
    const client = (region: string): ResourceExplorer2Client => {
      let c = clients.get(region);
      if (!c) {
        c = new ResourceExplorer2Client({ region, credentials, retryMode: 'adaptive', maxAttempts: 5 });
        clients.set(region, c);
      }
      return c;
    };
    const now = new Date().toISOString();
    const how = (s: string): string => `Resource Explorer · 역할 ${a.role} · ${s}`;
    try {
      // Where Resource Explorer is on, and whether one Region gathers the others.
      const indexes: { region: string; type: string }[] = [];
      try {
        for await (const page of paginateListIndexes({ client: client(login.region) }, {})) {
          for (const ix of page.Indexes ?? []) if (ix.Region) indexes.push({ region: ix.Region, type: ix.Type ?? '' });
        }
      } catch (e) {
        return { version: now, versionAt: now, how: how('색인 목록을 못 받음'), parts: [{ part: '(계정)', state: 'failed', reason: why(e) }], items: [], missed: 'all' };
      }
      if (!indexes.length) return { version: now, versionAt: now, how: how('꺼짐'), parts: [{ part: '(계정)', state: 'unread', reason: '못 봄: Resource Explorer가 꺼져 있음' }], items: [], missed: 'all' };
      const gather = indexes.find((i) => i.type === 'AGGREGATOR');
      const parts = new Map<string, SourcePart>();
      const items: SourceItem[] = [];
      const missed: string[] = [];
      for (const region of gather ? [gather.region] : indexes.map((i) => i.region)) {
        try {
          for await (const page of paginateListResources({ client: client(region), pageSize: 1000 }, {})) {
            for (const r of page.Resources ?? []) {
              if (!r.Arn || !r.ResourceType) continue;
              const part = r.Region || region;
              if (!parts.has(part)) parts.set(part, { part, state: 'parsed' });
              items.push({ part, locator: r.Arn, kind: r.ResourceType, name: nameOf(r.Arn), nameOnly: SECRET_TYPES.has(r.ResourceType) ? 'secret' : undefined });
            }
          }
          // A Region with an index but nothing in it still counts as seen.
          if (!gather && !parts.has(region)) parts.set(region, { part: region, state: 'parsed' });
        } catch (e) {
          parts.set(region, { part: region, state: 'failed', reason: why(e) });
          missed.push(region);
        }
      }
      // The gathering Region, or every Region asked, failed: nothing of the account was seen for sure.
      if (missed.length && (gather || missed.length === indexes.length)) return { version: now, versionAt: now, how: how('리전을 못 읽음'), parts: [...parts.values()].filter((p) => p.state === 'failed'), items: [], missed: 'all' };
      // With a gathering Region, every indexed Region it covers counts as seen.
      if (gather) for (const i of indexes) if (!parts.has(i.region)) parts.set(i.region, { part: i.region, state: 'parsed' });
      return { version: now, versionAt: now, how: how(gather ? `${gather.region}에서 모든 리전` : '리전마다'), parts: [...parts.values()], items, ...(missed.length ? { missed: [...missed, GLOBAL] } : {}) };
    } finally {
      for (const c of clients.values()) c.destroy();
    }
  }
}
