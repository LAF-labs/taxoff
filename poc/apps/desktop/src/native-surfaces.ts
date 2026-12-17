import type { Rectangle } from 'electron';

export const TOP_LAYERS = ['none', 'modal', 'cover'] as const;
export type TopLayer = (typeof TOP_LAYERS)[number];
export const PANE_KINDS = ['none', 'run', 'web'] as const;
export type PaneKind = (typeof PANE_KINDS)[number];

export interface ShellSurface {
  layer: TopLayer;
  chat: boolean;
  slot: Rectangle | null;
  pin: Rectangle | null;
  browser: PaneKind;
}

export const NOTHING_REPORTED: ShellSurface = { layer: 'cover', chat: false, slot: null, pin: null, browser: 'none' };

export interface NativeSurfaces {
  run: Rectangle | null;
  web: Rectangle | null;
  approvalBar: boolean;
  pinCells: Rectangle | null;
}

export function nativeSurfaces(locked: boolean, s: ShellSurface): NativeSurfaces {
  const covered = locked || s.layer === 'cover';
  const slot = covered || s.layer === 'modal' ? null : s.slot;
  return {
    run: s.browser === 'run' ? slot : null,
    web: s.browser === 'web' ? slot : null,
    approvalBar: s.chat && !covered,
    pinCells: s.pin,
  };
}
