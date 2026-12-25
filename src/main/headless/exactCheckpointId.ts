// Main-process only. Keep the unpacked native reader's imports self-contained:
// do not import its playerNetId.ts value helpers from the main entry point.
export function isCanonicalUInt64(value: unknown): value is string {
  return typeof value === 'string' && /^(?:0|[1-9][0-9]{0,19})$/.test(value) &&
    BigInt(value) <= 0xffffffffffffffffn
}
