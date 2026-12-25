// Slack in the person's words, for the core and the screen (J-122, 12-25).

// What Royal's Slack app may do (docs/slack-app.yaml), all of it reading, and
// what each is for. Slack says with each answer what the app was given
// (x-oauth-scopes), so what an app made earlier lacks is known at once.
export const SLACK_SCOPES: Record<string, string> = {
  'app_mentions:read': '내 태그 받기',
  'channels:history': '공개 채널의 글타래 읽기',
  'groups:history': '비공개 채널의 글타래 읽기',
  'channels:read': '공개 채널 이름 보기',
  'groups:read': '비공개 채널 이름 보기',
};

// A channel as shown: its name, or its ID while Slack does not tell the name
// (a channel's name has no capital letters, its ID no others).
export const channelLabel = (name: string): string => (/^[CG][A-Z0-9]{2,30}$/.test(name) ? `채널 ${name}` : `#${name}`);

// Why a thread could not be read, from Slack's error code (conversations.replies).
export function unreadWhy(code: string): string {
  switch (code) {
    case 'missing_scope':
      return '슬랙 앱에 이 채널을 읽을 권한이 없습니다. 비공개 채널이면 앱에 groups:history를 더하고 다시 설치하세요';
    case 'channel_not_found':
    case 'not_in_channel':
      return 'Iris가 이 채널에 없거나, 비공개 채널을 읽을 권한(groups:history)이 없습니다';
    case 'thread_not_found':
      return '글타래가 지워졌거나 찾지 못했습니다';
    case 'ratelimited':
      return '슬랙이 잠시 막았습니다. 조금 뒤 다시 태그하세요';
    case 'not_connected':
    case 'request_failed':
      return '슬랙에 닿지 않았습니다. 조금 뒤 다시 태그하세요';
    default:
      return '슬랙이 읽기를 거절했습니다';
  }
}
