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

export const call = <T>(method: string, params?: unknown): Promise<T> => window.royal.call(method, params) as Promise<T>;
export const onEvent = (cb: (name: string, params: unknown) => void): void => window.royal.onEvent(cb);
export const pathOf = (file: File): string => window.royal.pathOf(file);
