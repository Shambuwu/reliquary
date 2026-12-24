/** Exact ordered ArrowSlot.Status values from the pinned v0.115 engine. */
export type FoolArrowSlot = 'retrieved' | 'away'
export type FoolArrowSlotsObservation =
  | { status: 'observed'; slots: FoolArrowSlot[] }
  | { status: 'unavailable' | 'incomplete'; slots: null }

export function isFoolCharacter(characterId: string | null | undefined): boolean {
  const id = characterId?.trim().toUpperCase()
  return id === 'FOOL' || id === 'THE_FOOL'
}

/** A bounded projection, not a game slot-count limit. Zero is not absence. */
export function observedFoolArrowSlots(value: unknown): FoolArrowSlot[] | null {
  if (!Array.isArray(value) || value.length > 4096) return null
  for (const slot of value) if (slot !== 'retrieved' && slot !== 'away') return null
  return value.slice() as FoolArrowSlot[]
}

export function sameFoolArrowSlots(expected: FoolArrowSlot[], actual: unknown): boolean {
  const observed = observedFoolArrowSlots(actual)
  return observed !== null && observed.length === expected.length && observed.every((slot, i) => slot === expected[i])
}
