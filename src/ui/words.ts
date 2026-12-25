// The screen's words for Royal's own ideas, in one place, so a word can be
// changed once everywhere (J-58). Whole phrases live here when a Korean
// particle depends on the word before it.
const SSOT = 'SSOT';
const LINK = '배포 연결';
const MAP = '지도';

export const W = {
  ssot: SSOT,
  // Making the SSOT from everything chosen (the program reads; no AI).
  build: `${SSOT} 구성`,
  buildAsk: `고른 것으로 ${SSOT}를 구성할까요?`,
  building: `${SSOT} 구성 중`,
  built: `${SSOT} 구성을 마쳤습니다`,
  buildStart: `${SSOT} 구성 시작`,
  whenBuilding: `${SSOT}를 구성할 때`,
  makeAsk: `${SSOT}를 만들까요?`,
  inIt: `${SSOT}에 들어 있음`,
  // What the SSOT holds, folded in one line in the SSOT window.
  readList: '읽은 것',
  // A repo's link to the deploy documents that run it (J-55): a document names
  // the repo's address or runs an image named like it. Never by name (J-60).
  link: LINK,
  // The map (J-74): what each item leans on and what leans on it, each line
  // with its evidence and where it came from.
  map: MAP,
  // The refresh button (J-75 ①) and its steps, in the order they go.
  refresh: '최신화',
  refreshSteps: { fetch: '레포 받기', new: '새 레포 찾기', places: '새 레포 설명', map: MAP, items: '안쪽 항목 설명' },
  mapFind: `${MAP}에서 항목 이름으로 찾기`,
  leansOn: '기대는 것',
  leanedOn: '기대어 오는 것',
  // What a place may call through the shared packages it imports (the program follows the code; no AI).
  via: '꾸러미를 거쳐 부를 수 있음',
  viaIn: '꾸러미를 거쳐 이것을 부를 수 있는 곳',
  viaNote: '프로그램이 이음 · AI가 보지 않음',
  // path: a path a route sends to a service, decided by the AI (길 읽기).
  origin: { doc: '문서가 말함', file: '파일에서 확인', ai: 'AI가 읽고 정함', shape: '같은 모양으로 정함', path: '길을 보고 AI가 정함', host: '주소를 보고 AI가 정함', program: '배포 문서로 확인' },
  pathStep: '길 묻기',
  // What a board's session did, its tools included (K-84: it was called 터미널,
  // but it shows a record, and nothing can be typed in it).
  record: '기록',
} as const;
