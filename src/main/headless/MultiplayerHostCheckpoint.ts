import type { RawSnapshot } from '../scry/readerProtocol'
import type { RawCombatReplayTap } from '../scry/provider'
import { buildHeadlessLiveState } from './LiveCombatState'
import { twoSeatCheckpoint } from './twoSeatCheckpoint'

// Isolated host admission request. No engine execution or renderer
// publication here; all wire data is private. Guests may use only the
// observed native checkpoint, never a stale solo/host file.
export function prepareMultiplayerHostCheckpoint(raw: RawSnapshot, checkpoint: RawCombatReplayTap, hostModelHash: number) {
  const { replay, save, multiplayerContext: proof } = checkpoint
  const seats=proof?.savedRoster.length??0
  const correctOrigin=save?.origin==='snapshot-checkpoint'
    ? proof?.source==='snapshot' && (proof.saveOwner==='host'||proof.saveOwner==='guest')
    : (proof?.saveOwner==='host' && save?.origin!=='native-checkpoint') ||
      (proof?.saveOwner==='guest' && save?.origin==='native-checkpoint')
  if (!proof || !correctOrigin || seats<2||seats>4||raw.nGame?.playerCount!==seats ||
      proof.replayToken !== replay.replayToken || proof.eventCount !== replay.eventCount ||
      raw.combatReplay?.replayToken !== replay.replayToken || raw.combatReplay.eventCount !== replay.eventCount ||
      !raw.combatReplay.deltaComplete ||
      raw.combatReplay.checksumCount !== replay.checksumCount ||
      proof.checksums.length !== replay.checksumCount ||
      replay.nextChecksumId === null ||
      !proof.checksums.every((value,i)=>value.id===replay.nextChecksumId!+i&&
        Number.isInteger(value.checksum)&&value.checksum>=0&&value.checksum<=0xffffffff) ||
      replay.status !== 'recording' || !replay.complete || !replay.eventsComplete ||
      replay.events.length !== replay.eventCount || save?.status !== 'matched' || !save.saveJson ||
      save.startTime !== replay.checkpointStartTime || save.actIndex !== replay.checkpointActIndex ||
      save.playerCount !== seats || save.hasPreFinishedRoom !== replay.checkpointHasPreFinishedRoom ||
      proof.savedRoster[proof.localSeat] !== proof.localId || proof.metrics.length !== seats ||
      proof.liveOrder.length !== seats || new Set(proof.liveOrder).size !== seats ||
      !proof.liveOrder.every(seat => Number.isInteger(seat)&&seat>=0&&seat<seats)) return null
  const live = buildHeadlessLiveState(raw)
  if (!live.ok) return null
  const team = proof.metrics.map((row,i) => {
    if (row.seat !== i || !Object.values(row).every(v=>Number.isInteger(v) && v >= 0 && v <= 0x7fffffff) ||
        row.currentHp > row.maxHp) return null
    return {seat:row.seat,current_hp:row.currentHp,max_hp:row.maxHp,block:row.block,
      energy:row.energy,max_energy:row.maxEnergy,stars:row.stars}
  })
  if (team.some(row=>!row)) return null
  const local = team[proof.localSeat]
  if (!local || local.current_hp !== live.state.player.current_hp ||
      local.max_hp !== live.state.player.max_hp || local.block !== live.state.player.block ||
      local.energy !== live.state.player.energy || local.max_energy !== live.state.player.max_energy ||
      local.stars !== live.state.player.stars) return null
  try {
    const plan = twoSeatCheckpoint(save.saveJson,{...replay,status:'recording'},proof.savedRoster,proof.localId,hostModelHash)
    return {plan, replayEvents:replay.events, replayToken:replay.replayToken, expectedChecksums:proof.checksums,
      expectedLiveState:{...live.state,projected_seat:plan.localSeat,seat_metrics:team}}
  } catch { return null }
}
