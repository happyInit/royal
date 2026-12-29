// A short, soft sound when a board comes to the person (12-22 user: "내 차례가
// 되면 알림 소리도 울리게 할까? 사람이 알 수 있게", then "맥 알림은 띄우지 말자
// ... 소리만 나게하자"). Made in the page with Web Audio, the same on every
// system and with no sound file to carry: two quiet notes, about a third of a
// second. Turns that come close together ring once. The top line's 소리 button
// turns it off and on, kept across restarts (a meeting: off at once).
import { $, load, save } from './dom';
import { icon, named } from './icons';

const KEY = 'royal.sound';
// Turns within this long of a sound ring no more.
const QUIET_MS = 4000;
let on = load<string>(KEY, 'on') !== 'off';
let ctx: AudioContext | null = null;
let last = 0;

export function ding(): void {
  if (!on) return;
  const now = Date.now();
  if (now - last < QUIET_MS) return;
  last = now;
  try {
    ctx ??= new AudioContext();
    void ctx.resume();
    const at = ctx.currentTime + 0.02;
    // G5 then C6, each rising in 15 ms and fading out in about 0.2 s, at a low level.
    [784, 1047].forEach((hz, i) => {
      const o = ctx!.createOscillator();
      const g = ctx!.createGain();
      o.type = 'sine';
      o.frequency.value = hz;
      const s = at + i * 0.13;
      g.gain.setValueAtTime(0, s);
      g.gain.linearRampToValueAtTime(0.07, s + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, s + 0.22);
      o.connect(g).connect(ctx!.destination);
      o.start(s);
      o.stop(s + 0.25);
    });
  } catch {
    // No sound to make here: the lists still show the turn.
  }
}

export function initSound(): void {
  const b = $('soundbtn');
  const draw = (): void => {
    // A picture (J-94): the speaker with waves, or with a slash when off. Its
    // name stays 소리; whether it is on is aria-pressed and the title's first line.
    b.classList.toggle('off', !on);
    b.replaceChildren(icon(on ? 'sound' : 'soundOff'));
    named(b, '소리', on ? '켜짐: 판이 내 차례가 되거나(결정 · 내가 할 일 · 질문이나 승인) 곁가지가 오면 짧은 소리를 냅니다. 누르면 끕니다.' : '꺼짐: 내 차례 소리가 꺼져 있습니다. 누르면 켭니다.');
    b.setAttribute('aria-pressed', String(on));
  };
  b.onclick = () => {
    on = !on;
    save(KEY, on ? 'on' : 'off');
    draw();
    // Turned on: one sound now, to hear what it is.
    if (on) {
      last = 0;
      ding();
    }
  };
  draw();
}
