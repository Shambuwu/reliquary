/** Exact v0.115 Ironclad relic-local flags. Missing is never assumed false.
 * Keep this type-only: the unpacked native reader cannot import shared chunks. */
export type IroncladRelicKey =
  | 'demon_tongue_triggered_this_turn'
  | 'ruined_helmet_used_this_combat'
  | 'red_skull_strength_applied'

export type IroncladRelicObservation = Partial<Record<IroncladRelicKey, boolean>>
