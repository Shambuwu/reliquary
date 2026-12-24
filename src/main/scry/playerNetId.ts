/** Exact decimal identity, explicit absence, or malformed/unreadable. */
export type NetId = string | null | undefined

export function exactNetId(value: unknown): NetId {
  if (value === null || value === undefined) return null
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return undefined
  if (typeof value === 'string' && !/^\d{1,20}$/.test(value)) return undefined
  if (typeof value !== 'number' && typeof value !== 'bigint' && typeof value !== 'string') return undefined
  const id = BigInt(value)
  return id >= 0n && id <= 0xffffffffffffffffn ? id.toString() : undefined
}

/** Player and SerializablePlayer both use a CLR NetId auto-property.
 * Fall back to the exact backing field only when the public member was absent
 * or unreadable; an observed malformed non-null value remains invalid. */
export function readPlayerNetId(getValue: (key: string) => unknown): NetId {
  try {
    const value = getValue('NetId')
    if (value !== null && value !== undefined) return exactNetId(value)
  } catch { /* the pinned auto-property backing field may still be readable */ }
  try { return exactNetId(getValue('<NetId>k__BackingField')) ?? undefined }
  catch { return undefined }
}

/** LocalContext.NetId is Nullable<ulong>. Use the same CLR fields as replay. */
export function readLocalNetId(getValue: () => unknown): NetId {
  try {
    const value = getValue()
    if (value && typeof value === 'object') {
      const boxed = value as { get?: (key: string) => unknown }
      const present = boxed.get?.('hasValue')
      if (present === false) return null
      if (present !== true) return undefined
      return exactNetId(boxed.get?.('value')) ?? undefined
    }
    return exactNetId(value)
  } catch {
    return undefined
  }
}
