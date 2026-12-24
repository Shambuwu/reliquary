/** Exact ordered occupied slots. Empty slots are implied by capacity, not fake IDs. */
export interface DefectOrbQueue {
  capacity: number
  ids: string[]
}

export type DefectOrbQueueObservation =
  | { status: 'observed'; queue: DefectOrbQueue }
  | { status: 'unavailable' | 'incomplete'; queue: null }

export function isDefectCharacter(characterId: string | null | undefined): boolean {
  const id = characterId?.trim().toUpperCase()
  return id === 'DEFECT' || id === 'THE_DEFECT' || id === 'ROBOT'
}

/** OrbCmd.AddSlots clamps to ten in the pinned v0.115 engine. Zero is legal. */
export function observedDefectOrbQueue(value: unknown): DefectOrbQueue | null {
  if (!value || typeof value !== 'object') return null
  const { capacity, ids } = value as { capacity?: unknown; ids?: unknown }
  if (typeof capacity !== 'number' || !Number.isInteger(capacity) || capacity < 0 || capacity > 10 ||
      !Array.isArray(ids) || ids.length > capacity ||
      ids.some(id => typeof id !== 'string' || id.length === 0 || id.trim() !== id)) return null
  return { capacity, ids: ids.slice() }
}

/** A decision from a pre-orb-parity host must not masquerade as verified. */
export function sameDefectOrbQueue(expected: DefectOrbQueue, actual: unknown): boolean {
  const observed = observedDefectOrbQueue(actual)
  return observed !== null && observed.capacity === expected.capacity &&
    observed.ids.length === expected.ids.length && observed.ids.every((id, i) => id === expected.ids[i])
}
