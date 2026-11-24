import type { GridCell } from '../map/coordinates'

/*
 * Common interface for all grid planners (A*, Dijkstra, Weighted A*).
 * All of them share the same map representation, 8-directional moves (orthogonal 1, diagonal √2,
 * no corner cutting) and differ only in how the heuristic is weighted.
 */

export type AlgorithmId = 'astar' | 'dijkstra' | 'weighted-astar'

export interface SearchOptions {
  readonly algorithm: AlgorithmId
  /**
   * Heuristic weight w in f = g + w·h. Required for `weighted-astar` (w ≥ 1);
   * ignored otherwise (A* uses 1, Dijkstra uses 0).
   */
  readonly weight?: number
}

/**
 * - `found`: a path was returned.
 * - `no_path`: inputs were valid but the goal is unreachable (a valid result).
 * - `invalid_input`: start or goal outside the grid, or the goal cell is an obstacle.
 */
export type SearchTermination = 'found' | 'no_path' | 'invalid_input'

export interface SearchStats {
  /**
   * Nodes actually expanded: popped from the open set while not yet closed, then closed and
   * their neighbors examined. Stale or duplicate heap entries that are discarded on pop are
   * NOT counted. The goal counts as expanded when it is popped (search stops there).
   */
  readonly nodesExpanded: number
  /** Entries pushed onto the open set, including the start and including duplicates for cells reached again with a better g. */
  readonly nodesGenerated: number
}

export interface SearchResult {
  readonly termination: SearchTermination
  /** Cell path start → goal inclusive; null unless `termination === 'found'`. */
  readonly path: GridCell[] | null
  /** Path cost in cell units (1 per orthogonal step, √2 per diagonal); null without a path. */
  readonly cost: number | null
  readonly stats: SearchStats
}
