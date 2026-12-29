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
