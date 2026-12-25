// The one thing that differs between the two sides of a comparison (J-124):
// the map (with, without), the model, or one line of a board's instructions
// (as it is, left out). Everything else is the same for both.
import { boardInstructions, type Flow } from '../boards/flow';
import type { ModelPick } from '../types';

export interface Arm {
  // How the results call it.
  name: string;
  map: boolean;
  pick: ModelPick;
  // The start of the instruction lines left out.
  without: string | null;
}

// "map", "model=opus:high,opus:medium" (model:effort, each side) or "without=<how a line starts>".
export function readChange(change: string, base: ModelPick): [Arm, Arm] {
  const arm = (name: string, x: Partial<Arm> = {}): Arm => ({ name, map: true, pick: base, without: null, ...x });
  if (change === 'map') return [arm('지도 있이'), arm('지도 없이', { map: false })];
  const eq = change.indexOf('=');
  const [kind, value] = eq < 0 ? [change, ''] : [change.slice(0, eq), change.slice(eq + 1).trim()];
  if (kind === 'model') {
    const sides = value.split(',').map((v) => v.trim()).filter(Boolean);
    if (sides.length !== 2 || sides[0] === sides[1]) throw new Error('model은 서로 다른 둘을 쉼표로 적습니다. 예: model=opus:high,opus:medium');
    const [a, b] = sides.map((v) => {
      const [model, effort] = v.split(':');
      if (!/^[A-Za-z0-9.[\]_-]{1,60}$/.test(model ?? '') || (effort !== undefined && !/^[a-z]{1,10}$/.test(effort))) throw new Error(`모델 이름이 맞지 않습니다: ${v}`);
      return arm(v, { pick: { model: model!, ...(effort ? { effort } : {}) } });
    });
    return [a!, b!];
  }
  if (kind === 'without' && value) return [arm('지시문 그대로'), arm('한 줄 뺌', { without: value })];
  throw new Error('바꿀 것은 map, model=<하나>,<다른 하나>, without=<지시문 줄의 첫머리> 가운데 하나입니다');
}

// Royal's tools a board has and a try does not: a line that speaks of one
// would send it looking for what is not there. The map's go with the map.
const BOARD_TOOLS = ['name_board', 'hand_to_iris', 'take_over_note', 'board_record'];
const MAP_TOOLS = ['map_find', 'map_item'];

const TRY = [
  'This is a try of one question. Nobody answers you back, and there is no work to do: your first report is the only one, and it has to hold the whole answer.',
  'You can only read, and only in the folder you start in. It holds copies of the repositories the question is about, one folder each, at one fixed commit. In each, COMMIT-MESSAGES.txt holds the commit messages up to that commit (you have no git here). Some files are left out because they hold secret values; COMMIT-MESSAGES.txt is not part of the repository.',
  'Say for each fact where it is (repository, file, line, or commit). Say apart what you only infer, and what cannot be known from these files.',
];

export function instructionsFor(arm: Arm, flow: Flow): string {
  const absent = [...BOARD_TOOLS, ...(arm.map ? [] : MAP_TOOLS)];
  const lines = boardInstructions(flow, 'try')
    .split('\n')
    .filter((l) => !absent.some((t) => l.includes(t)));
  const kept = arm.without === null ? lines : lines.filter((l) => !l.startsWith(arm.without!));
  if (arm.without !== null && kept.length === lines.length) throw new Error(`그 말로 시작하는 지시문 줄이 없습니다: ${arm.without.slice(0, 80)}`);
  return [...kept, ...TRY].join('\n');
}
