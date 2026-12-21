// A board's way of working (step 2). The stages are Royal's own, Preflop to
// Showdown; the importance levels and what each means come from the bundles
// (flow.json, a later bundle replacing the list), so a team names its own.
import * as fs from 'node:fs';

export const STAGES = ['Preflop', 'Flop', 'Turn', 'River', 'Showdown'] as const;
export type Stage = (typeof STAGES)[number];

export interface Flow {
  importance: { name: string; meaning: string }[];
}

export function loadFlow(files: string[]): Flow {
  let importance: Flow['importance'] = [];
  for (const f of files) {
    let d: unknown;
    try {
      d = JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch {
      continue;
    }
    const list = (d as { importance?: unknown } | null)?.importance;
    if (!Array.isArray(list)) continue;
    const ok = list.filter((x): x is { name: string; meaning: string } => !!x && typeof x.name === 'string' && !!x.name.trim() && typeof x.meaning === 'string');
    if (ok.length) importance = ok.map((x) => ({ name: x.name.trim(), meaning: x.meaning.trim() }));
  }
  return { importance };
}

// What a board's session is told, after its name: how a board goes and how
// the person answers. The header it is asked for is what Royal reads.
export function boardInstructions(flow: Flow): string {
  const levels = flow.importance.length ? flow.importance.map((l) => `- ${l.name}: ${l.meaning}`).join('\n') : '- (no levels set: write how heavy the work is in a word)';
  return [
    'This conversation is one board in Royal: one piece of work, from the request to its end, in this one conversation.',
    'Work in stages: Preflop (understand the request and propose a plan: what, why, how, and how heavy it is), Flop (look at the real state), Turn (do it), River (check it), Showdown (report the result).',
    'Open with a Preflop report and wait for the person: do not start the work before they answer it. After that, a Call covers the steps your last report proposed; stop and report before a step it did not cover.',
    'Begin every report with a header line in square brackets: [Stage · Importance], for example [Flop · High Card]. Stage is one of Preflop, Flop, Turn, River, Showdown. Importance is one of:',
    levels,
    'End each report with your recommendation and what you need from the person.',
    'The person answers with buttons. "Call": go on as recommended, within what was approved. "Check": later (stop and wait). "Fold": the board ends. Anything else they write is a Raise: a change or a question to answer before going on.',
  ].join('\n');
}

// The header a report begins with, "[Stage · Importance ...]" (the stage may
// carry a word after it, as in "Turn 끝"). Importance is one of the bundle's
// names when there are names; otherwise the second part as written.
export function readHeader(text: string, flow: Flow): { stage: Stage | null; importance: string | null } | null {
  const m = /^\s*\[([^\]\n]{3,120})\]/.exec(text);
  if (!m) return null;
  const parts = m[1]!.split('·').map((p) => p.trim()).filter(Boolean);
  const first = parts[0]?.split(/\s+/)[0] ?? '';
  const stage = STAGES.find((s) => s.toLowerCase() === first.toLowerCase()) ?? null;
  if (!stage) return null;
  const names = flow.importance.map((l) => l.name);
  const importance = names.length ? (parts.slice(1).map((p) => names.find((n) => n.toLowerCase() === p.toLowerCase())).find(Boolean) ?? null) : (parts[1] ?? null);
  return { stage, importance };
}
