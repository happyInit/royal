// How Royal's programs speak to each other and to an agent: one JSON value to
// a line, which ends at \n and nowhere else. Node's readline ends a line at
// U+2028 and U+2029 too, and JSON holds those as they are: a board had read a
// document with them, so every answer that carried its conversation came cut
// in two and was thrown away, and its card never opened (12-27).
import { StringDecoder } from 'node:string_decoder';
import type { Readable } from 'node:stream';

// Each line as it comes whole. A character whose bytes come in two pieces is
// put together first: a local socket on macOS gives 8 KB at a time, and long
// words the person allowed came back with broken letters.
export function eachLine(from: Readable, on: (line: string) => void): void {
  const letters = new StringDecoder('utf8');
  let begun: string[] = [];
  const take = (text: string): void => {
    let at = 0;
    for (let nl = text.indexOf('\n'); nl !== -1; nl = text.indexOf('\n', at)) {
      const line = begun.join('') + text.slice(at, nl);
      begun = [];
      at = nl + 1;
      on(line);
    }
    if (at < text.length) begun.push(text.slice(at));
  };
  from.on('data', (d: Buffer) => take(letters.write(d)));
  // What was left without its \n when the other side ended.
  from.on('end', () => {
    take(letters.end());
    if (begun.length) on(begun.join(''));
    begun = [];
  });
}

// A value as its line. The two go as escapes, the same JSON, for a reader that
// ends its lines at them (the agent's may).
export const jsonLine = (v: unknown): string => `${JSON.stringify(v).replace(/[\u2028\u2029]/g, (c) => (c === '\u2028' ? '\\u2028' : '\\u2029'))}\n`;

// The number of the call a line answers, when the line itself cannot be read
// (null: it says none), so that whoever asked is told and does not wait on.
export const lineId = (line: string): number | null => {
  const m = /^\{"id":(\d+),/.exec(line);
  return m ? Number(m[1]) : null;
};
