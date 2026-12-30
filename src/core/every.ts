// Something looked at now and then. What goes wrong in it is said in the log,
// and it is looked at again the next time: thrown out of a timer (the data
// locked by another program for a moment, say), it would end the core, and
// every board with it (12-29).
export function every(ms: number, what: string, look: () => unknown): void {
  setInterval(() => {
    Promise.resolve()
      .then(look)
      .catch((e: unknown) => console.error(`[${what}] ${(e as Error).message}`));
  }, ms).unref();
}

// Whether the computer has been awake for a while, for what is not to begin in
// one of the few seconds a sleeping one wakes for by itself: a session started
// there would be cut off, and right after a real wake the network is not back
// yet. Asked at each look: looks further apart than they are set say it slept.
export class Awake {
  private last = 0;
  private since = 0;

  constructor(
    private readonly apart: number,
    private readonly need: number,
  ) {}

  look(now = Date.now()): boolean {
    // (A clock set back starts it anew too: else nothing would begin until it has caught up.)
    if (now < this.last || now - this.last > this.apart * 2) this.since = now;
    this.last = now;
    return now - this.since >= this.need;
  }
}
