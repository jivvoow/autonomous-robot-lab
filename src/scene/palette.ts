/**
 * Colors used inside the 3D scene.
 * UI-facing values mirror the design tokens in src/index.css — keep them in sync.
 */
export const palette = {
  background: '#0d1017', // --color-base (also the fog colour)
  floor: '#111622',
  accent: '#5c8dff', // --color-accent
  warn: '#f2b84b', // --color-warn

  gridLine: '#262f40', // a step above --color-line; that token is too faint on the floor
  gridBorder: '#565f73', // --color-subtle

  obstacle: '#7d8590', // neutral grey: reads as solid mass against the floor, not as another dark-blue surface
  path: '#5c8dff', // --color-accent

  robotBody: '#c9d1d9',
  robotDeck: '#1a2028',
  robotBumper: '#161b21',
  robotTyre: '#0d1014',
  robotHub: '#8a94a8', // --color-muted
  robotSensor: '#2e3742',
  robotEmitter: '#e8ecf4', // --color-fg
  robotLightOff: '#565f73', // --color-subtle
} as const
