// The net: the last check on any text before it goes to an AI. The structure
// rules decide what is read at all (files that hold values are never opened);
// this catches what they miss in what is read: values shaped like keys and
// tokens, and values given to names that mean a secret. Masked in place and
// counted, never kept. The shapes come from each maker's own documents, not
// from another tool's rule list:
// - GitHub token prefixes: docs.github.com/en/authentication/keeping-your-account-and-data-secure/about-authentication-to-github#githubs-token-formats
// - AWS access key ID prefixes (AKIA, ASIA): docs.aws.amazon.com/IAM/latest/UserGuide/reference_identifiers.html#identifiers-unique-ids
// - Slack token prefixes (xoxb-, xoxp- and the like): api.slack.com/concepts/token-types
// - Private keys in PEM text: RFC 7468 · JSON Web Tokens: RFC 7519 · a password in an address: RFC 3986 (userinfo)

export const MASK = '‹가림›';

// A name that means a secret, as a key in YAML, JSON, .ini or shell text.
const SECRET_NAME = String.raw`[\w.-]*(?:pass(?:word|wd)?|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|credentials?|auth[_-]?key)[\w.-]*`;

type Rule = [RegExp, (m: string, ...g: string[]) => string];

// Keys and tokens known by their shape alone, wherever they stand.
const SHAPES: Rule[] = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, () => MASK],
  [/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, () => MASK],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, () => MASK],
  [/\bxox[a-z]-[A-Za-z0-9-]{10,}/g, () => MASK],
  [/\bxapp-[A-Za-z0-9-]{10,}/g, () => MASK],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, () => MASK],
  // scheme://user:password@host keeps the user and the host.
  [/\b([a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:)([^\s@/]+)@/gi, (_m, head) => `${head}${MASK}@`],
  // A value in an address's query (RFC 3986, section 3.4) under a name that means a secret:
  // ?key=… · &access_token=… · &X-Amz-Signature=… (a place to fill in, {key} or :key, is no value).
  [
    new RegExp(String.raw`([?&](?:${SECRET_NAME}|[\w.-]*signature|service[_-]?key|key|sig)=)([^\s&#"'\x60<>()\\]+)`, 'gi'),
    (m, head, value) => (isReference(value) || /^[{:]/.test(value) ? m : `${head}${MASK}`),
  ],
];
const RULES: Rule[] = [
  ...SHAPES,
  // name: value · name = value · "name": "value" (a reference such as ${{ secrets.X }} or $VAR is no value).
  [
    new RegExp(String.raw`((?:^|[\s{,;"'])${SECRET_NAME}["']?\s*[:=]\s*)(["']?)([^\s"',;#}]+)\2`, 'gim'),
    (m, head, q, value) => (isReference(value) ? m : `${head}${q}${MASK}${q}`),
  ],
  // A long run of mixed letters and digits, like a key encoded in base64 (hex such as commit ids stays).
  [/\b[A-Za-z0-9+/_-]{32,}={0,2}/g, (m) => (/[a-z]/.test(m) && /[A-Z]/.test(m) && /\d/.test(m) ? MASK : m)],
];

function isReference(v: string): boolean {
  return /^\$\{?\{?|^<.*>$|^%\(|^\{\{/.test(v) || v === MASK || /^(true|false|null|none|yes|no|required|optional)$/i.test(v) || v.length < 4;
}

// Whether a line holds a key or a token known by its shape (a command the
// person writes, toolsignins.ts: the rules by a name nearby or by a long run of
// letters would take ordinary commands for one).
export const keyIn = (line: string): boolean => net(line, SHAPES).masked > 0;

export function net(text: string, rules = RULES): { text: string; masked: number } {
  let masked = 0;
  let out = text;
  for (const [re, to] of rules) {
    out = out.replace(re, (...a: unknown[]) => {
      const m = a[0] as string;
      const r = to(m, ...(a.slice(1, -2) as string[]));
      if (r !== m) masked++;
      return r;
    });
  }
  return { text: out, masked };
}
