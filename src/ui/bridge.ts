interface RoyalBridge {
  call(method: string, params?: unknown): Promise<unknown>;
  onEvent(cb: (name: string, params: unknown) => void): void;
  pathOf(file: File): string;
}

declare global {
  interface Window {
    royal: RoyalBridge;
  }
}

// Electron puts words of its own before an error that comes over the bridge
// ("Error invoking remote method 'royal:call': Error: …"): the screen shows Royal's only.
const plain = (e: unknown): Error => new Error((e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, ''));

export const call = <T>(method: string, params?: unknown): Promise<T> =>
  (window.royal.call(method, params) as Promise<T>).catch((e: unknown) => {
    throw plain(e);
  });
export const onEvent = (cb: (name: string, params: unknown) => void): void => window.royal.onEvent(cb);
export const pathOf = (file: File): string => window.royal.pathOf(file);
