import { describe, expect, it } from 'vitest'
import { MinHeap } from './minHeap'

describe('MinHeap', () => {
  it('returns undefined when empty', () => {
    const heap = new MinHeap<number>((a, b) => a < b)
    expect(heap.size).toBe(0)
    expect(heap.pop()).toBeUndefined()
  })

  it('pops items in ascending order, including duplicates', () => {
    const heap = new MinHeap<number>((a, b) => a < b)
    const values = [5, 3, 9, 1, 3, 7, 0, 8, 2, 6, 4, 1]
    for (const v of values) heap.push(v)
    expect(heap.size).toBe(values.length)
    const out: number[] = []
    while (heap.size > 0) out.push(heap.pop() as number)
    expect(out).toEqual([...values].sort((a, b) => a - b))
  })

  it('handles interleaved push and pop', () => {
    const heap = new MinHeap<number>((a, b) => a < b)
    heap.push(4)
    heap.push(2)
    expect(heap.pop()).toBe(2)
    heap.push(1)
    heap.push(3)
    expect(heap.pop()).toBe(1)
    expect(heap.pop()).toBe(3)
    expect(heap.pop()).toBe(4)
    expect(heap.pop()).toBeUndefined()
  })

  it('uses the supplied comparator', () => {
    const heap = new MinHeap<{ k: number }>((a, b) => a.k > b.k)
    for (const k of [1, 5, 3]) heap.push({ k })
    expect(heap.pop()).toEqual({ k: 5 })
  })
})
