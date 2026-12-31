export type IconName =
  | 'crosshair'
  | 'medical'
  | 'wrench'
  | 'radar'
  | 'play'
  | 'target'
  | 'keyboard'
  | 'arrow-left'
  | 'check'
  | 'x'
  | 'chevron-up'
  | 'chevron-down'
  | 'flag'
  | 'shield'
  | 'base'
  | 'users'
  | 'crown'
  | 'scope'
  | 'armor'
  | 'blast'
  | 'skull'
  | 'radio'
  | 'alert'
  | 'lock'
  | 'slot-muzzle'
  | 'slot-barrel'
  | 'slot-underbarrel'
  | 'slot-optic'
  | 'slot-tactical'
  | 'slot-magazine'
  | 'slot-stock'
  | 'slot-grip'
  | 'slot-ammo';

const ICON_PATHS: Record<IconName, string> = {
  crosshair: '<circle cx="12" cy="12" r="6.5"/><path d="M12 2v3.5M12 18.5V22M2 12h3.5M18.5 12H22"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/>',
  medical: '<path d="M9.5 3.5h5v6h6v5h-6v6h-5v-6h-6v-5h6z"/>',
  wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-8 8l-6.9 6.9a2.12 2.12 0 0 1-3-3l6.9-6.9a6 6 0 0 1 8-8l-3.8 3.8z"/>',
  radar: '<path d="M19.1 4.9A10 10 0 1 0 22 12"/><path d="M15.5 8.5a5 5 0 1 0 1.5 3.5"/><path d="M12 12 19 5"/><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/>',
  play: '<path d="M7 4.5v15l12-7.5z" fill="currentColor" stroke="none"/>',
  target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.5"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22"/>',
  keyboard: '<rect x="2.5" y="5.5" width="19" height="13" rx="2"/><path d="M6.5 9.5h11M6.5 13h2M11 13h6.5M8 15.8h8"/>',
  'arrow-left': '<path d="M19 12H5M11.5 18.5 5 12l6.5-6.5"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  'chevron-up': '<path d="m5.5 15 6.5-6.5 6.5 6.5"/>',
  'chevron-down': '<path d="m5.5 9 6.5 6.5L18.5 9"/>',
  flag: '<path d="M5 21V4"/><path d="M5 4.5c3.5-1.8 6.5 1.8 14 0v8.5c-7.5 1.8-10.5-1.8-14 0"/>',
  shield: '<path d="M12 21.5s7.5-3.8 7.5-9.5V5.2L12 2.5 4.5 5.2V12c0 5.7 7.5 9.5 7.5 9.5z"/>',
  base: '<path d="m12 2.5 8.5 4.8v9.4L12 21.5l-8.5-4.8V7.3z"/><rect x="8.5" y="8.5" width="7" height="7" rx="0.8"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="3.5"/><path d="M21.5 21v-2a4 4 0 0 0-3-3.87M16 3.6a3.5 3.5 0 0 1 0 6.8"/>',
  crown: '<path d="m3 7 4.5 4.5L12 4l4.5 7.5L21 7l-1.5 11h-15z"/><path d="M5.5 21h13"/>',
  scope: '<circle cx="12" cy="12" r="7"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/>',
  armor: '<path d="M3.5 15h17l.5 4H3z"/><path d="M6.5 15v-3.5h8l3 3.5"/><path d="M12 11.5V8h8"/>',
  blast: '<circle cx="12" cy="12" r="3.5"/><path d="M12 2v3.5M12 18.5V22M2 12h3.5M18.5 12H22M4.9 4.9l2.5 2.5M16.6 16.6l2.5 2.5M19.1 4.9l-2.5 2.5M7.4 16.6l-2.5 2.5"/>',
  skull: '<path d="M12 3a8 8 0 0 0-8 8c0 2.6 1.3 4.7 3.2 5.9V20h9.6v-3.1c1.9-1.2 3.2-3.3 3.2-5.9a8 8 0 0 0-8-8Z"/><circle cx="9" cy="11.5" r="1.3" fill="currentColor" stroke="none"/><circle cx="15" cy="11.5" r="1.3" fill="currentColor" stroke="none"/><path d="M10 20v-2M14 20v-2"/>',
  radio: '<rect x="3" y="9.5" width="18" height="11" rx="2"/><path d="m7 9.5 10-6"/><circle cx="8" cy="15" r="1.5"/><path d="M13 13h5M13 16.5h5"/>',
  alert: '<path d="M10.3 4 2 18.2a2 2 0 0 0 1.7 3h16.6a2 2 0 0 0 1.7-3L13.7 4a2 2 0 0 0-3.4 0Z"/><path d="M12 9.5V14M12 17.5h.01"/>',
  lock: '<rect x="4.5" y="11" width="15" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',

  'slot-muzzle': '<rect x="3" y="9" width="15" height="6" rx="1"/><path d="M7 9v6M11 9v6M15 9v6M18 10.5h3v3h-3"/>',
  'slot-barrel': '<path d="M2.5 10h15.5v4H2.5z"/><path d="M18 8.5h3.5v7H18z"/>',
  'slot-underbarrel': '<path d="M3 6.5h18M5 6.5v3h14v-3"/><path d="M10 9.5h4l1 10h-6z"/>',
  'slot-optic': '<rect x="5" y="7.5" width="14" height="9" rx="2"/><circle cx="12" cy="12" r="2"/><path d="M8 16.5v3M16 16.5v3M4 19.5h16"/>',
  'slot-tactical': '<rect x="3" y="8" width="11" height="8" rx="1.5"/><path d="M17 9.5h3M17 12h4.5M17 14.5h3"/>',
  'slot-magazine': '<path d="M7 3.5h10V11c0 4-1.5 7.5-4.5 9.5H5.5c2.5-3 3-6.5 2.5-10z"/><path d="M7.2 8h9.8"/>',
  'slot-stock': '<path d="M3.5 9.5H11l7.5-3v11l-7.5-3H3.5z"/><path d="M18.5 6.5v11"/>',
  'slot-grip': '<rect x="6" y="3.5" width="12" height="4" rx="1"/><path d="M9 7.5h7l-2.5 12H7z"/>',
  'slot-ammo': '<path d="M6.5 21V9a2.5 2.5 0 0 1 5 0v12zM6.5 12h5"/><path d="M15 21v-9.5a2 2 0 0 1 4 0V21z"/>',
};

export function icon(name: IconName, size = 16, className = ''): string {
  const cls = className ? `ui-icon ${className}` : 'ui-icon';
  return `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICON_PATHS[name]}</svg>`;
}
