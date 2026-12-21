// The screen's words for Royal's own ideas, in one place, so a word can be
// changed once everywhere (J-58). Whole phrases live here when a Korean
// particle depends on the word before it.
const SSOT = 'SSOT';
const LINK = '배포 연결';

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
} as const;
