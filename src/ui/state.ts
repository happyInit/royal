// Agent state shared by the screens, refreshed from the core.
import type { AuthStatus, Detection, PluginInfo } from '../core/types';
import { call } from './bridge';
import { errText } from './dom';

export interface PluginView extends PluginInfo {
  detection?: Detection;
  auth?: AuthStatus;
  busy: boolean;
  error?: string;
}

export const plugins = new Map<string, PluginView>();
const listeners: (() => void)[] = [];

export function onChange(fn: () => void): void {
  listeners.push(fn);
}

export function changed(): void {
  if (frame) cancelAnimationFrame(frame);
  frame = 0;
  for (const fn of listeners) fn();
}

// For what comes in pieces, many a second (a reply as it is written): the
// screens are drawn once for all that came, as the page draws its next frame.
// Drawn at each piece, the page fell behind the pieces and then drew every one
// it had missed: what the person pressed meanwhile showed seconds later (12-28
// user: "순간적으로 키가 아예 안먹히는 경우가 있네").
let frame = 0;
export function changedSoon(): void {
  frame ||= requestAnimationFrame(changed);
}

// First run goes through the setup steps in order. The side list can open one
// of them again; that one shows until it is closed.
export type SetupStep = 'ssot' | 'models' | 'scan';
let reopened: SetupStep | null = null;
export const reopenedStep = (): SetupStep | null => reopened;
export function reopenStep(step: SetupStep | null): void {
  reopened = step;
  changed();
}

export const registered = (): PluginView[] => [...plugins.values()].filter((v) => v.attached);
export const busy = (): boolean => registered().some((v) => v.busy);
export const isUsable = (v: PluginView): boolean => v.attached && Boolean(v.detection?.selected) && v.auth?.state === 'loggedIn';
export const usable = (): PluginView[] => registered().filter(isUsable);
export const down = (): PluginView[] => registered().filter((v) => !v.busy && !isUsable(v));

export function timeLeft(iso?: string): string {
  const ms = iso ? Date.parse(iso) - Date.now() : NaN;
  if (Number.isNaN(ms)) return '로그인됨';
  if (ms <= 0) return '만료됨';
  const h = Math.floor(ms / 3_600_000);
  return h >= 48 ? `${Math.floor(h / 24)}일 남음` : `${h}시간 남음`;
}

export function statusOf(v: PluginView): { cls: 'ok' | 'bad' | 'wait' | 'muted'; text: string } {
  if (v.busy) return { cls: 'wait', text: '확인 중' };
  if (!v.attached) return { cls: 'muted', text: '등록 안 함' };
  if (v.detection && !v.detection.selected) return { cls: 'bad', text: '설치 없음' };
  if (v.auth?.state === 'loggedIn') return { cls: 'ok', text: timeLeft(v.auth.expiresAt) };
  if (v.auth?.state === 'loggedOut') return { cls: 'bad', text: '로그아웃' };
  return { cls: 'wait', text: '모름' };
}

// Updates in place, so a refresh that is still running keeps writing to the
// object the screens read.
export async function loadPlugins(): Promise<void> {
  const list = await call<PluginInfo[]>('plugins.list');
  for (const p of list) {
    const v = plugins.get(p.id);
    if (!v) plugins.set(p.id, { ...p, busy: false });
    else {
      Object.assign(v, p);
      if (!p.attached) v.auth = undefined;
    }
  }
  changed();
}

// Finding the install happens for every agent (path and version only).
// Sign-in state is read only for registered agents.
export async function refreshPlugin(id: string, detect: boolean): Promise<PluginView | undefined> {
  const v = plugins.get(id);
  if (!v) return undefined;
  v.busy = true;
  changed();
  try {
    if (detect || !v.detection) v.detection = await call<Detection>('agent.detect', { plugin: id });
    const auth = v.attached ? await call<AuthStatus>('agent.authStatus', { plugin: id }) : undefined;
    // No answer this time says nothing new: what it said last stands (the boards show only while it is signed in).
    if (auth?.state !== 'unknown' || v.auth?.state !== 'loggedIn') v.auth = auth;
    v.error = undefined;
  } catch (e) {
    v.error = errText(e);
  }
  v.busy = false;
  changed();
  return v;
}

export async function refreshAll(): Promise<void> {
  await Promise.all([...plugins.keys()].map((id) => refreshPlugin(id, true)));
}

export async function setRegistered(id: string, on: boolean): Promise<void> {
  await call(on ? 'plugins.attach' : 'plugins.detach', { plugin: id });
  await loadPlugins();
}
