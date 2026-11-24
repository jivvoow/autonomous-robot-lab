/** What a click on the grid does. */
export type EditMode = 'goal' | 'obstacle'

/**
 * Robot drive state.
 * Phase 2 drives in a straight line, so `blocked` means an obstacle sits on that line;
 * path planning around obstacles arrives with A* in Phase 3.
 */
export type DriveStatus = 'idle' | 'moving' | 'arrived' | 'blocked'
