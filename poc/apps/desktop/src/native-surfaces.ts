import type { Rectangle } from 'electron';

export const TOP_LAYERS = ['none', 'modal', 'cover'] as const;
export type TopLayer = (typeof TOP_LAYERS)[number];
export const PANEL_KINDS = ['other', 'browser', 'inbox'] as const;
export type PanelKind = (typeof PANEL_KINDS)[number];

export interface SecretSlot extends Rectangle {
  ask: string | null;
  focus: boolean;
  invalid: boolean;
  disabled: boolean;
  font: number;
  card: boolean;
}

export interface ShellSurface {
  layer: TopLayer;
  chat: boolean;
  slot: Rectangle | null;
  pin: Rectangle | null;
  secret: SecretSlot | null;
  panel: PanelKind;
}

export const NOTHING_REPORTED: ShellSurface = { layer: 'cover', chat: false, slot: null, pin: null, secret: null, panel: 'other' };

export interface NativeSurfaces {
  hometax: Rectangle | null;
  approvalBar: boolean;
  pinCells: Rectangle | null;
  secretField: SecretSlot | null;
}

export function nativeSurfaces(locked: boolean, s: ShellSurface): NativeSurfaces {
  const covered = locked || s.layer === 'cover';
  return {
    hometax: covered || s.layer === 'modal' ? null : s.slot,
    approvalBar: s.chat && !covered,
    pinCells: s.pin,
    secretField: locked ? null : s.secret,
  };
}
