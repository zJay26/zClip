import type { ProjectSnapshot } from './project-store-types'

export const HISTORY_LIMIT = 100
const RETAINED_BUDGET = 128 * 1024 * 1024
const costs = new WeakMap<ProjectSnapshot, WeakMap<ProjectSnapshot, number>>()

/** Estimate additional retained object storage. Unchanged subtrees cost
 * nothing. Avoid serializing large word lists to calculate this estimate. */
function changedBytes(old: unknown, next: unknown): number {
  if (old === next || old == null) return 0
  if (typeof old === 'string') return 16 + old.length * 2
  if (typeof old !== 'object') return 8
  if (Array.isArray(old)) {
    const newer = Array.isArray(next) ? next : []
    let bytes = 32 + old.length * 8
    for (let i = 0; i < old.length && bytes < RETAINED_BUDGET; i++) {
      bytes += changedBytes(old[i], newer[i])
    }
    return bytes
  }
  const newer = next && typeof next === 'object' ? next : {}
  let bytes = 48
  for (const key of Object.keys(old)) {
    bytes += 24 + changedBytes(Reflect.get(old, key), Reflect.get(newer, key))
    if (bytes >= RETAINED_BUDGET) break
  }
  return bytes
}

function retainedByOlder(older: ProjectSnapshot, newer: ProjectSnapshot) {
  let entries = costs.get(older)
  if (!entries) {
    entries = new WeakMap()
    costs.set(older, entries)
  }
  let bytes = entries.get(newer)
  if (bytes === undefined) {
    bytes = changedBytes(older, newer)
    entries.set(newer, bytes)
  }
  return bytes
}

export function appendHistory(history: ProjectSnapshot[], snapshot: ProjectSnapshot): ProjectSnapshot[] {
  let first = history.length
  let newer = snapshot
  let budget = RETAINED_BUDGET
  while (first > 0 && history.length - first < HISTORY_LIMIT - 1) {
    const older = history[first - 1]
    budget -= retainedByOlder(older, newer)
    if (budget < 0) break
    first--
    newer = older
  }
  return [...history.slice(first), snapshot]
}

function equalRecords(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((item, i) => equalRecords(item, b[i]))
  }
  if (Array.isArray(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(k =>
    Object.prototype.hasOwnProperty.call(b, k) && equalRecords(Reflect.get(a, k), Reflect.get(b, k)))
}

export const snapshotsEqual = (a: ProjectSnapshot, b: ProjectSnapshot): boolean => equalRecords(a, b)
