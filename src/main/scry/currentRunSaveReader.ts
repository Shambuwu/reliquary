import { copyFile, readFile, readdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { isCanonicalUInt64 } from '../headless/exactCheckpointId';
import { parseCheckpointJson } from '../headless/parseCheckpointJson';

export type LiveRunSaveStatus =
  | 'matched'
  | 'mismatch'
  | 'not-found'
  | 'ambiguous'
  | 'unstable'
  | 'unreadable'
  | 'invalid-start-time';

export interface LiveRunSaveResult {
  status: LiveRunSaveStatus
  startTime: number
  actIndex: number | null
  playerCount: number | null
  hasPreFinishedRoom: boolean | null
  saveJson: string | null
  sizeBytes: number | null
  mtimeMs: number | null
  diag: string | null
  /** Disk checkpoint or gameplay projection of the native MCR. */
  origin?: 'disk' | 'native-checkpoint' | 'snapshot-checkpoint'
}

interface Candidate {
  path: string
  stat: { size: number; mtimeMs: number }
  saveJson: string
}

const MAX_SAVE_BYTES = 16 * 1024 * 1024;
const RETRY_DELAYS_MS = [80, 180];

/**
 * Read-only lookup for the single-player checkpoint saved at map-point entry.
 *
 * The game writes:
 *   %APPDATA%\SlayTheSpire2\steam\<steamid>\[modded]\profile<N>\saves\current_run.save
 *
 * We match the JSON start_time to the start_time stored in the replay's
 * SerializableRun and the live RunManager. Act, player count, and
 * pre-finished-room presence are returned for a second checkpoint identity
 * check. A name/path match alone is never enough.
 */
export class CurrentRunSaveReader {
  private cached: Candidate | null = null;

  constructor(private readonly appDataDir: string) {}

  async read(startTime: number | null): Promise<LiveRunSaveResult> {
    return this.readCandidate(startTime, null);
  }

  /** Only a proven local host may request the distinct multiplayer file.
   * Candidate IDs are compared exactly in game-authored checkpoint order. */
  async readMultiplayer(startTime: number | null, roster: readonly string[]): Promise<LiveRunSaveResult> {
    if (roster.length < 2 || roster.length > 4 || new Set(roster).size !== roster.length ||
        !roster.every(isCanonicalUInt64))
      return this.result('mismatch', startTime ?? 0, null, 'Multiplayer checkpoint roster is incomplete.');
    return this.readCandidate(startTime, roster);
  }

  private async readCandidate(startTime: number | null, roster: readonly string[] | null): Promise<LiveRunSaveResult> {
    if (!Number.isSafeInteger(startTime) || (startTime ?? 0) <= 0) {
      return this.result('invalid-start-time', Number(startTime) || 0, null,
        'No valid run start timestamp was available for checkpoint matching.');
    }
    const key = startTime as number;

    const paths = await this.findCandidates(roster ? 'current_run_mp.save' : 'current_run.save');
    if (!paths.length) {
      return this.result('not-found', key, null,
        roster ? 'No active multiplayer host save was found.' : 'No active single-player save was found under the game user-data directory.');
    }

    const matches: Candidate[] = [];
    let unstable = false;
    let unreadable = false;

    for (const candidatePath of paths) {
      const candidate = await this.readStable(candidatePath, key);
      if (candidate.kind === 'match' && (!roster || exactSavedRoster(candidate.value.saveJson, roster))) matches.push(candidate.value);
      else if (candidate.kind === 'unstable') unstable = true;
      else if (candidate.kind === 'unreadable') unreadable = true;
    }

    if (matches.length > 1) {
      return this.result('ambiguous', key, null,
        'More than one active save matched the replay checkpoint timestamp.');
    }
    if (matches.length === 1) {
      this.cached = matches[0]!;
      const value = matches[0]!;
      const header = this.readHeader(value.saveJson);
      return {
        status: 'matched',
        startTime: key,
        ...header,
        saveJson: value.saveJson,
        sizeBytes: value.stat.size,
        mtimeMs: value.stat.mtimeMs,
        diag: null, origin: 'disk'
      };
    }
    if (unstable) {
      return this.result('unstable', key, null,
        'The active save was changing while it was read. The next poll will retry.');
    }
    if (unreadable) {
      return this.result('unreadable', key, null,
        'The active save exists but could not be read safely.');
    }
    return this.result('not-found', key, null,
      roster ? 'No multiplayer host save matched the replay timestamp and ordered roster.' : 'No current_run.save had the exact start_time of the live combat replay.');
  }

  private result(
    status: LiveRunSaveStatus,
    startTime: number,
    saveJson: string | null,
    diag: string
  ): LiveRunSaveResult {
    return {
      status,
      startTime,
      actIndex: null,
      playerCount: null,
      hasPreFinishedRoom: null,
      saveJson,
      sizeBytes: null,
      mtimeMs: null,
      diag
    };
  }

  private readHeader(saveJson: string): {
    actIndex: number | null;
    playerCount: number | null;
    hasPreFinishedRoom: boolean | null;
  } {
    try {
      const raw = JSON.parse(saveJson) as {
        current_act_index?: unknown;
        players?: unknown;
        pre_finished_room?: unknown;
      };
      const actIndex = Number.isSafeInteger(raw.current_act_index)
        ? raw.current_act_index as number
        : null;
      const playerCount = Array.isArray(raw.players) ? raw.players.length : null;
      const hasPreFinishedRoom = Object.prototype.hasOwnProperty.call(raw, 'pre_finished_room')
        ? raw.pre_finished_room !== null
        : null;
      return { actIndex, playerCount, hasPreFinishedRoom };
    } catch {
      return { actIndex: null, playerCount: null, hasPreFinishedRoom: null };
    }
  }

  private async findCandidates(fileName: 'current_run.save' | 'current_run_mp.save'): Promise<string[]> {
    const root = join(this.appDataDir, 'SlayTheSpire2', 'steam');
    let accounts: string[];
    try {
      accounts = await readdir(root);
    } catch {
      return [];
    }

    const out: string[] = [];
    for (const accountId of accounts) {
      const account = join(root, accountId);
      for (const base of [account, join(account, 'modded')]) {
        let profiles: string[];
        try {
          profiles = await readdir(base);
        } catch {
          continue;
        }
        for (const profile of profiles) {
          if (!/^profile\d+$/i.test(profile)) continue;
          const path = join(base, profile, 'saves', fileName);
          try {
            const info = await stat(path);
            if (info.isFile() && info.size > 0) out.push(path);
          } catch {
            // A profile may exist without a live run. History files are not candidates.
          }
        }
      }
    }
    return [...new Set(out)];
  }

  private async readStable(path: string, startTime: number): Promise<
    | { kind: 'match'; value: Candidate }
    | { kind: 'no-match' }
    | { kind: 'unstable' }
    | { kind: 'unreadable' }
  > {
    const cached = this.cached;
    if (cached?.path === path) {
      try {
        const current = await stat(path);
        if (current.size === cached.stat.size && current.mtimeMs === cached.stat.mtimeMs) {
          const runStart = this.readStartTime(cached.saveJson);
          if (runStart === startTime) return { kind: 'match', value: cached };
        }
      } catch {
        // Fall through and try a fresh read.
      }
    }

    for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
      try {
        const before = await stat(path);
        if (!before.isFile() || before.size <= 0 || before.size > MAX_SAVE_BYTES) {
          return { kind: 'unreadable' };
        }
        let text: string;
        try {
          text = await readFile(path, 'utf8');
        } catch {
          // The game can hold the file open during a checkpoint update. Copying
          // to a temp file mirrors SaveScribe's defensive path; the source itself
          // is never written, renamed or removed.
          const tmp = join(tmpdir(), 'reliquary-live-run-' + randomUUID() + '.save');
          try {
            await copyFile(path, tmp);
            text = await readFile(tmp, 'utf8');
          } catch {
            if (attempt === RETRY_DELAYS_MS.length) return { kind: 'unreadable' };
            await delay(RETRY_DELAYS_MS[attempt]!);
            continue;
          } finally {
            await unlink(tmp).catch(() => {});
          }
        }

        const after = await stat(path);
        if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
          if (attempt === RETRY_DELAYS_MS.length) return { kind: 'unstable' };
          await delay(RETRY_DELAYS_MS[attempt]!);
          continue;
        }
        if (after.size !== Buffer.byteLength(text, 'utf8')) {
          if (attempt === RETRY_DELAYS_MS.length) return { kind: 'unstable' };
          await delay(RETRY_DELAYS_MS[attempt]!);
          continue;
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          if (attempt === RETRY_DELAYS_MS.length) return { kind: 'unstable' };
          await delay(RETRY_DELAYS_MS[attempt]!);
          continue;
        }
        const value = parsed as { start_time?: unknown } | null;
        const timestamp = typeof value?.start_time === 'number'
          ? value.start_time
          : typeof value?.start_time === 'string'
            ? Number(value.start_time)
            : NaN;
        if (!Number.isSafeInteger(timestamp) || timestamp <= 0) return { kind: 'unreadable' };
        if (timestamp !== startTime) return { kind: 'no-match' };
        return {
          kind: 'match',
          value: { path, stat: { size: after.size, mtimeMs: after.mtimeMs }, saveJson: text }
        };
      } catch {
        if (attempt === RETRY_DELAYS_MS.length) return { kind: 'unreadable' };
        await delay(RETRY_DELAYS_MS[attempt]!);
      }
    }
    return { kind: 'unreadable' };
  }

  private readStartTime(saveJson: string): number | null {
    try {
      const value = (JSON.parse(saveJson) as { start_time?: unknown } | null)?.start_time;
      const start = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
      return Number.isSafeInteger(start) && start > 0 ? start : null;
    } catch {
      return null;
    }
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Match exact numeric source tokens, not rounded JS values. */
function exactSavedRoster(text: string, roster: readonly string[]): boolean {
  try {
    const raw = parseCheckpointJson(text)
    return Array.isArray(raw?.players) && raw.players.length === roster.length &&
      roster.every((id,i) => raw.players[i]?.net_id === id)
  } catch { return false }
}
