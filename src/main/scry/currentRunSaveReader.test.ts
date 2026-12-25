import { prepareMultiplayerHostCheckpoint } from '../headless/MultiplayerHostCheckpoint'
import { snapshot } from '../headless/__tests__/LiveCombatState.test'
import type { RawCombatReplayTap } from './provider'
import { twoSeatCheckpoint } from '../headless/twoSeatCheckpoint'
import type { RawCombatReplay } from './readers'
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CurrentRunSaveReader } from './currentRunSaveReader';

function saveJson(startTime: number, actIndex: number, players: number, preFinishedRoom: unknown = null): string {
  return JSON.stringify({
    start_time: startTime,
    current_act_index: actIndex,
    players: Array.from({ length: players }, (_, index) => ({ id: String(index + 1) })),
    pre_finished_room: preFinishedRoom
  });
}

async function makeProfile(root: string, account: string, profile: string, contents: string, fileName = 'current_run.save'): Promise<string> {
  const path = join(root, 'SlayTheSpire2', 'steam', account, profile, 'saves', fileName);
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, contents, 'utf8');
  return path;
}

export async function runCurrentRunSaveReaderTests(): Promise<void> {
  // A two-seat candidate must not pass through JSON.stringify after parsing.
  const ids = ['18446744073709551614','18446744073709551615']
  const streams = '{"stream":{"counter":4,"s0":18446744073709551615,"s1":0,"s2":2,"s3":3}}'
  const players = ids.map(id => '{"net_id":'+id+',"rng":{"seed":5,"rngs":'+streams+'}}')
  const json = '{"start_time":77,"current_act_index":1,"rng":{"seed":"TEST","rngs":'+streams+'},"players":['+players.join(',')+']}'
  const replay = {status:'recording',headerComplete:true,checkpointPresent:true,
    version:'v0.115.0',gitCommit:'5b7e59a8',modelIdHash:42,runStartTime:77,checkpointStartTime:77,
    checkpointActIndex:1,checkpointPlayerCount:2,checkpointHasPreFinishedRoom:false,
    choiceIds:[0],rewardIds:[3,4],nextHookId:0,nextActionId:7,nextChecksumId:8} as RawCombatReplay
  const prepare = (data=json, delta:Partial<RawCombatReplay>={}, local=ids[1]) =>
    twoSeatCheckpoint(data,{...replay,...delta},ids,local,42)
  const plan = prepare()
  assert.equal(plan.json,json)
  assert.equal(plan.localSeat,1)
  assert.deepEqual(plan.header.choiceIds,[0])
  assert.deepEqual(plan.header.rewardIds,[3,4])
  assert.equal(prepare(json,{},ids[0]).localSeat,0)
  assert.throws(()=>prepare(json,{},'3'))
  for(const bad of [json.replace(ids[0],ids[1]),json.replace(players.join(','),players.slice().reverse().join(',')),
    json.replace('"s2":2','"s2":-1'),json.replace('"counter":4','"counter":null'),
    json.replace('"s0":18446744073709551615','"s0":18446744073709551616'),json.replace('77','78')])
    assert.throws(()=>prepare(bad))
  for(const delta of [{choiceIds:null},{choiceIds:[0,0,0]},{nextChecksumId:-1},{nextActionId:2**32},
    {rewardIds:[0,2**31]},{gitCommit:'unknown'},{checkpointActIndex:0},{modelIdHash:43},
    {checkpointPlayerCount:1},{checkpointHasPreFinishedRoom:true}]) assert.throws(()=>prepare(json,delta))

  const root = await mkdtemp(join(tmpdir(), 'reliquary-current-run-selfcheck-'));
  try {
    const mpReader = new CurrentRunSaveReader(root);
    const mpJson = json.replace('"start_time":77','"start_time":77,"pre_finished_room":null');
    const mpPath = await makeProfile(root,'76561198000001001','profile1',mpJson,'current_run_mp.save');
    // A solo path with the same timestamp must not be used by multiplayer.
    await makeProfile(root,'76561198000001001','profile1',saveJson(77,1,1));
    const hostSave = await mpReader.readMultiplayer(77,ids);
    assert.equal(hostSave.status,'matched');
    assert.equal(hostSave.saveJson,mpJson);
    assert.equal(hostSave.hasPreFinishedRoom,false);
    const raw = snapshot();
    raw.nGame!.playerCount = 2;
    raw.combatReplay = {...replay,replayToken:'host-proof',eventCount:0,deltaComplete:true,checksumCount:0};
    const p = raw.enemies!.player!;
    const ctx: RawCombatReplayTap = {
      replay: {...replay,replayToken:'host-proof',eventCount:0,events:[],eventsComplete:true,complete:true,checksumCount:0},
      save:hostSave,
      multiplayerContext:{localId:ids[1],saveOwner:'host',savedRoster:ids,localSeat:1,
        liveOrder:[0,1],replayToken:'host-proof',eventCount:0,checksums:[],
        metrics:[{seat:0,currentHp:12,maxHp:40,block:0,energy:3,maxEnergy:3,stars:0},
          {seat:1,currentHp:p.currentHp!,maxHp:p.maxHp!,block:p.block!,energy:p.energy!,maxEnergy:p.maxEnergy!,stars:p.stars!}]}
    }
    const admitted = prepareMultiplayerHostCheckpoint(raw,ctx,42);
    assert.ok(admitted);
    assert.equal(admitted.plan.localSeat,1);
    assert.equal(admitted.expectedLiveState.seat_metrics[0]?.current_hp,12);
    const guest = structuredClone(ctx); guest.multiplayerContext!.saveOwner='guest';
    assert.equal(prepareMultiplayerHostCheckpoint(raw,guest,42),null);
    guest.save!.origin='native-checkpoint';
    assert.equal(prepareMultiplayerHostCheckpoint(raw,guest,42)?.plan.localSeat,1);
    const mislabeled=structuredClone(ctx);mislabeled.save!.origin='native-checkpoint';
    assert.equal(prepareMultiplayerHostCheckpoint(raw,mislabeled,42),null);
    const snapshotGuest=structuredClone(guest);snapshotGuest.save!.origin='snapshot-checkpoint';
    assert.equal(prepareMultiplayerHostCheckpoint(raw,snapshotGuest,42),null,'typed snapshot must have explicit private provenance');
    snapshotGuest.multiplayerContext!.source='snapshot';
    assert.equal(prepareMultiplayerHostCheckpoint(raw,snapshotGuest,42)?.plan.localSeat,1);
    const snapshotHost=structuredClone(snapshotGuest);snapshotHost.multiplayerContext!.saveOwner='host';
    assert.equal(prepareMultiplayerHostCheckpoint(raw,snapshotHost,42)?.plan.localSeat,1);
    const stale = structuredClone(ctx); stale.multiplayerContext!.metrics[1].energy++;
    assert.equal(prepareMultiplayerHostCheckpoint(raw,stale,42),null);
    const mismatch = structuredClone(raw); mismatch.combatReplay!.eventCount=1;
    assert.equal(prepareMultiplayerHostCheckpoint(mismatch,ctx,42),null);
    assert.equal(prepareMultiplayerHostCheckpoint(raw,ctx,43),null);
    assert.equal((await mpReader.read(77)).playerCount,1);
    assert.equal((await mpReader.readMultiplayer(77,ids.slice().reverse())).status,'not-found');
    assert.equal((await mpReader.readMultiplayer(77,[ids[0],ids[0]])).status,'mismatch');
    const wrongRoster = mpJson.replace(ids[0],'18446744073709551613');
    await makeProfile(root,'76561198000001002','profile2',wrongRoster,'current_run_mp.save');
    assert.equal((await mpReader.readMultiplayer(77,ids)).saveJson,mpJson);
    await makeProfile(root,'76561198000001003','profile3',mpJson,'current_run_mp.save');
    assert.equal((await mpReader.readMultiplayer(77,ids)).status,'ambiguous');
    assert.equal(await readFile(mpPath,'utf8'),mpJson);

    const expected = saveJson(1_766_000_123, 2, 2);
    const savePath = await makeProfile(root, '76561198000000001', 'profile1', expected);
    const before = await stat(savePath);

    const reader = new CurrentRunSaveReader(root);
    const matched = await reader.read(1_766_000_123);
    assert.equal(matched.status, 'matched');
    assert.equal(matched.startTime, 1_766_000_123);
    assert.equal(matched.actIndex, 2);
    assert.equal(matched.playerCount, 2);
    assert.equal(matched.hasPreFinishedRoom, false);
    assert.equal(matched.saveJson, expected);

    // Reading the same stable save again may use the metadata cache, but it
    // must return identical bytes and must never mutate the game's file.
    const cached = await reader.read(1_766_000_123);
    assert.equal(cached.status, 'matched');
    assert.equal(cached.saveJson, expected);
    assert.equal(await readFile(savePath, 'utf8'), expected);
    const after = await stat(savePath);
    assert.equal(after.size, before.size);
    assert.equal(after.mtimeMs, before.mtimeMs);

    // Matching only the profile path is not enough. The live MCR's start_time
    // must exactly identify the save.
    const wrongRun = await reader.read(1_766_000_124);
    assert.equal(wrongRun.status, 'not-found');
    assert.equal(wrongRun.saveJson, null);

    // A profile may contain a current save, but missing checkpoint identity
    // must not be papered over by picking the only file that happens to exist.
    assert.equal((await reader.read(null)).status, 'invalid-start-time');
    assert.equal((await reader.read(0)).status, 'invalid-start-time');

    // Two profiles with the same run timestamp are ambiguous, not a basis for
    // choosing a possibly stale or cloud-synced checkpoint.
    await makeProfile(root, '76561198000000002', 'profile2', expected);
    const ambiguous = await new CurrentRunSaveReader(root).read(1_766_000_123);
    assert.equal(ambiguous.status, 'ambiguous');
    assert.equal(ambiguous.saveJson, null);

    // The active save's checkpoint identity is surfaced independently so the
    // provider can compare it against the replay's act/player/room metadata.
    const mismatchFields = saveJson(1_766_000_123, 1, 1, { room_type: 'MONSTER' });
    const isolatedRoot = await mkdtemp(join(tmpdir(), 'reliquary-current-run-mismatch-'));
    try {
      await makeProfile(isolatedRoot, '76561198000000003', 'profile1', mismatchFields);
      const mismatchCandidate = await new CurrentRunSaveReader(isolatedRoot).read(1_766_000_123);
      assert.equal(mismatchCandidate.status, 'matched');
      assert.equal(mismatchCandidate.actIndex, 1);
      assert.equal(mismatchCandidate.playerCount, 1);
      assert.equal(mismatchCandidate.hasPreFinishedRoom, true);
    } finally {
      await rm(isolatedRoot, { recursive: true, force: true });
    }

    // No installation is a normal absence, not an exception or an invented run.
    const emptyRoot = await mkdtemp(join(tmpdir(), 'reliquary-current-run-empty-'));
    try {
      assert.equal((await new CurrentRunSaveReader(emptyRoot).read(1_766_000_123)).status, 'not-found');
    } finally {
      await rm(emptyRoot, { recursive: true, force: true });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
