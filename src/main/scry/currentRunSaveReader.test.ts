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

async function makeProfile(root: string, account: string, profile: string, contents: string): Promise<string> {
  const path = join(root, 'SlayTheSpire2', 'steam', account, profile, 'saves', 'current_run.save');
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, contents, 'utf8');
  return path;
}

export async function runCurrentRunSaveReaderTests(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'reliquary-current-run-selfcheck-'));
  try {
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
