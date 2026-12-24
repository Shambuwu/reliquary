/** Only the game's observed nonnegative integer star balance is meaningful.
 * In particular, do not treat an unavailable reading as zero. */
export function observedStarBalance(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

/** Use the actual character identity, never the presence of a star field (the
 * engine supplies it for other characters too). Regent's known alias is also
 * supported by the existing policy model resolver. */
export function isRegentCharacter(characterId: string | null | undefined): boolean {
  const id = characterId?.trim().toUpperCase()
  return id === 'REGENT' || id === 'THE_REGENT'
}
