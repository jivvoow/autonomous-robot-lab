/** What a click on the grid does. */
export type EditMode = 'goal' | 'obstacle'

/**
 * Robot drive state. `unreachable` means A* found no path to the goal; the robot finishes
 * its current cell move and waits until an obstacle edit opens a route.
 */
export type DriveStatus = 'idle' | 'moving' | 'arrived' | 'unreachable'
