/**
 * Colors used inside the 3D scene.
 * UI-facing values mirror the design tokens in src/index.css — keep them in sync.
 */
export const palette = {
  background: '#07090c', // --color-base
  floor: '#121821',
  accent: '#3ddbc3', // --color-accent
  warn: '#f2b84b', // --color-warn

  gridLine: '#27313c', // a step above --color-line; that token is too faint on the floor
  gridBorder: '#566170', // --color-subtle

  obstacle: '#7d8590', // neutral grey: reads as solid mass against the floor, not as another dark-blue surface
  path: '#3ddbc3', // --color-accent

  robotBody: '#c9d1d9',
  robotDeck: '#1a2028',
  robotBumper: '#161b21',
  robotTyre: '#0d1014',
  robotHub: '#8b97a6', // --color-muted
  robotSensor: '#2e3742',
  robotEmitter: '#e6edf3', // --color-fg
  robotLightOff: '#566170', // --color-subtle
} as const
