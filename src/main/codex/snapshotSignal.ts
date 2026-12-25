/* eslint-disable @typescript-eslint/no-explicit-any */
export interface SnapshotSignal {
  building: boolean
  version: number | null
  signal: string | null
}

// The lake-era status reports a cursor and counts, not an atomic revision ID.
// Use them as change signals; the age ceiling still applies to unchanged signals.
export function snapshotSignal(value: any): SnapshotSignal {
  const version = Number.isSafeInteger(value?.version) && value.version >= 0 ? value.version as number : null
  if (typeof value?.building !== 'boolean' && version === null) throw new Error('Invalid Codex snapshot status')
  const builtAt = typeof value?.built_at === 'number' && Number.isFinite(value.built_at) && value.built_at > 0
    ? value.built_at : typeof value?.built_at === 'string' && value.built_at.length <= 80 && Number.isFinite(Date.parse(value.built_at))
      ? value.built_at : null
  const through = typeof value?.data_through === 'string' && value.data_through.length <= 80 &&
    Number.isFinite(Date.parse(value.data_through)) ? value.data_through : null
  const total = Number.isSafeInteger(value?.total_runs) && value.total_runs >= 0 ? value.total_runs : null
  return { building: value?.building === true, version,
    signal: version !== null ? JSON.stringify(['version', version]) :
      through !== null || builtAt !== null ? JSON.stringify(['lake', builtAt, through, total]) : null }
}
