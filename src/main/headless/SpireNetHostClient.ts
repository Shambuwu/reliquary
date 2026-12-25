import { stopProcess } from './stopProcess'
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { constants as osConstants, setPriority } from 'node:os'
import type { SpireAdvisorHistoryFrame } from './SpireAdvisorRuntime'

export interface SpireNetShadowSummary {
  ok: boolean
  status: string
  detail: string
  branch_depth?: number
  decision_hash?: string
  shadow_hash?: string
  expected_hash?: string
  hash_match?: boolean
  shadow_kind?: number
  shadow_n_actions?: number
  replay_events_consumed?: number
  live_state_match?: boolean
  live_state_detail?: string
  live_state_fields_compared?: number
  policy_history?: SpireAdvisorHistoryFrame[]
  trailing_obs?: string
  total_ms?: number
  restore_ms?: number
  rollout_ms?: number
  hp_after?: number
  max_hp?: number
  potions_after?: number
  root_signature?: string
  candidate_fingerprint?: string
  local_seat?: number
  round?: number
  candidates?: Array<{index:number;seat:number;fingerprint:string;card_id:string;card_upgrade:number;
    card_cost:number;hand_index:number;target_id:number|null;target_name:string|null;target_side:'ally'|'enemy'|null}>
  checksums_matched?: number
  enemy_hp_removed?: number
  enemy_block_removed?: number
  local_hp_delta?: number
  local_block_delta?: number
  local_energy_delta?: number
  teammate_hp_delta?: number
  teammate_block_delta?: number
  rng_unchanged?: boolean
  decision_snapshot?: {
    // Optional for legacy solo hosts. Multiplayer admission requires all seat fields.
    seat_count?: number
    acting_seat?: number
    seat_mask?: number
    decision_kind: string
    action_count: number
    actions: Array<{
      index: number
      seat?: number
      fingerprint: string
      verb: string
      decision_kind: string
      selection_kind: string | null
      selection_prompt: string | null
      selection_pile: string | null
      source_id: string | null
      potion_id: string | null
      target_name: string | null
      target_side: 'ally' | 'enemy' | null
      target_is_self: boolean
      target_type: string | null
      source_kind: string
      source_index: number
      card_id: string | null
      card_upgrade: number | null
      card_cost: number | null
      card_resolved_cost?: number | null
      card_costs_x: boolean | null
      card_modifiers?: unknown
      target_id: number | null
      target_model_id: string | null
      target_hp: number | null
      target_block: number | null
    }>
    state_signature: string
    state: Record<string, unknown>
  } | null
}

export interface SpireNetShadowRequest {
  op: 'shadow_run'
  mode: 'verify_only' | 'decision' | 'branch'
  exact_replay: true
  save_json: string
  replay_actions: []
  replay_events: unknown[]
  replay_complete: true
  replay_event_count: number
  checkpoint_present: true
  game_version: string
  game_commit: string
  model_id_hash: number
  replay_header: {
    next_action_id: number
    next_checksum_id: number
    next_hook_id: number
    choice_ids: number[]
    reward_ids: number[]
  }
  expected_live_state: Record<string, unknown>
  expected_obs_hash: 0
  expected_kind: -1
  expected_n_actions: -1
  reset_flags?: number
  branch_actions?: number[]
  branch_action_fingerprints?: string[]
  max_steps: number
}

export interface SpireNetMultiplayerRequest {
  op:'mp_prefix'
  plan: unknown
  replayEvents: unknown[]
  expectedChecksums: {id:number;checksum:number}[]
  expectedLiveState: unknown
  candidate_fingerprint?: string
  root_signature?: string
}
type HostRequest = SpireNetShadowRequest | SpireNetMultiplayerRequest

interface PendingRequest {
  resolve: (value: SpireNetShadowSummary) => void
  reject: (error: Error) => void
  timeout: NodeJS.Timeout
}

/**
 * Long-lived SpireNet --shadow-serve process. Requests are serialized because
 * one HostSession owns the process-wide game singletons. Hypothetical branches
 * must use separate client processes, never concurrent RunEpisodes here.
 */
export class SpireNetHostClient {
  private child: ChildProcessWithoutNullStreams | null = null
  private pending: PendingRequest | null = null
  private output = Buffer.alloc(0)
  private stderrTail = ''
  private closed = false

  constructor(
    private readonly executable: string,
    private readonly vocabDirectory: string,
    private readonly timeoutMs = 45_000,
    private readonly gameDirectory?: string,
    private readonly dotnetRoot?: string,
    private readonly onStateChange?: () => void,
    private readonly privateOutput = false,
    private readonly backgroundWork = false
  ) {}

  get isRunning(): boolean {
    return this.child !== null && !this.child.killed && !this.closed
  }

  verifyReplay(request: HostRequest): Promise<SpireNetShadowSummary> {
    if (this.closed) return Promise.reject(new Error('SpireNet host client is closed.'))
    if (this.pending) return Promise.reject(new Error('SpireNet host already has an outstanding request.'))
    const child = this.ensureProcess()

    return new Promise<SpireNetShadowSummary>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.fail(new Error('SpireNet replay verification timed out.'))
      }, this.timeoutMs)
      this.pending = { resolve, reject, timeout }

      try {
        const json = Buffer.from(JSON.stringify(request), 'utf8')
        if (json.length === 0 || json.length > 16 * 1024 * 1024) {
          throw new Error('SpireNet replay request exceeds the 16 MiB protocol limit.')
        }
        const packet = Buffer.allocUnsafe(4 + json.length)
        packet.writeUInt32LE(json.length, 0)
        json.copy(packet, 4)
        child.stdin.write(packet)
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  dispose(): Promise<void> {
    this.closed = true
    if (this.pending) {
      clearTimeout(this.pending.timeout)
      this.pending.reject(new Error('SpireNet host client disposed.'))
      this.pending = null
    }
    const child = this.child
    this.child = null
    if (child) this.onStateChange?.()
    return stopProcess(child)
  }

  private ensureProcess(): ChildProcessWithoutNullStreams {
    if (this.child && !this.child.killed && !this.closed) return this.child

    // Verbose startup diagnostics are written to stderr, never to the binary
    // stdout protocol. Capture them so a startup exit is actionable in the UI.
    const args = ['--shadow-serve', '--vocab-dir', this.vocabDirectory, '--verbose']
    if (this.gameDirectory) args.push('--game-dir', this.gameDirectory)
    const env = { ...process.env }
    if(this.backgroundWork) env.DOTNET_PROCESSOR_COUNT='1' // runtime parallelism hint, not an OS CPU cap
    if (this.dotnetRoot) {
      env.DOTNET_ROOT = this.dotnetRoot
      env.DOTNET_ROOT_X64 = this.dotnetRoot
      env.PATH = this.dotnetRoot + (process.platform === 'win32' ? ';' : ':') + (env.PATH ?? '')
    }
    const child = spawn(this.executable, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env
    })
    // Change only our own spawned co-op host, never the game or user processes.
    if(this.backgroundWork&&child.pid&&process.platform==='win32'){
      try{setPriority(child.pid,osConstants.priority.PRIORITY_BELOW_NORMAL)}catch{ /* scheduling hint may be unavailable */ }
    }
    this.child = child
    this.onStateChange?.()
    this.output = Buffer.alloc(0)
    this.stderrTail = ''

    child.stdout.on('data', (chunk: Buffer) => {
      if(this.child!==child)return // ignore a timed-out/disposed generation
      this.output = this.output.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.output, chunk])
      this.readFrames()
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if(this.child!==child)return
      if (this.privateOutput) return // no game-authored state in console/telemetry
      const text = chunk.toString('utf8').trim()
      if (text) {
        this.stderrTail = (this.stderrTail + text + '\n').slice(-6_000)
        console.log('[SpireNet]', text.slice(0, 2000))
      }
    })
    child.on('error', (error) => {if(this.child===child)this.fail(new Error('Could not start SpireNet host: ' + error.message))})
    child.on('close', (code, signal) => {
      if(this.child!==child)return // late old close must not reject a newer request
      this.child = null
      this.onStateChange?.()
      if (this.pending) {
        const diagnostic = this.stderrTail.trim()
        const suffix = diagnostic ? ': ' + diagnostic.slice(-2_400) : ''
        this.fail(new Error(
          'SpireNet host exited before completing the request (code=' + code + ', signal=' + signal + ').' + suffix
        ))
      }
    })
    return child
  }

  private readFrames(): void {
    while (this.output.length >= 4) {
      const payloadLength = this.output.readUInt32LE(0)
      if (payloadLength < 1 || payloadLength > 32 * 1024 * 1024) {
        this.fail(new Error('SpireNet returned an invalid frame length: ' + payloadLength))
        return
      }
      if (this.output.length < 4 + payloadLength) return

      const payload = this.output.subarray(4, 4 + payloadLength)
      this.output = this.output.subarray(4 + payloadLength)
      const tag = payload[0]
      if (tag !== 2) {
        this.fail(new Error('Expected a SpireNet DONE frame during verify_only, received tag ' + tag + '.'))
        return
      }
      if (payload.length < 5) {
        this.fail(new Error('SpireNet DONE frame is truncated.'))
        return
      }
      const jsonLength = payload.readUInt32LE(1)
      if (jsonLength <= 0 || 5 + jsonLength > payload.length) {
        this.fail(new Error('SpireNet DONE frame contains an invalid JSON length.'))
        return
      }

      let summary: SpireNetShadowSummary
      try {
        summary = JSON.parse(payload.subarray(5, 5 + jsonLength).toString('utf8')) as SpireNetShadowSummary
        const trailingObservation = payload.subarray(5 + jsonLength)
        if (trailingObservation.length > 0) summary.trailing_obs = trailingObservation.toString('base64')
      } catch (error) {
        this.fail(new Error('Could not decode SpireNet DONE summary: ' + String(error)))
        return
      }
      const pending = this.pending
      if (!pending) {
        this.fail(new Error('SpireNet returned a response when no request was pending.'))
        return
      }
      clearTimeout(pending.timeout)
      this.pending = null
      pending.resolve(summary)
    }
  }

  private fail(error: Error): void {
    const pending = this.pending
    this.pending = null
    if (pending) {
      clearTimeout(pending.timeout)
      pending.reject(error)
    }
    const child = this.child
    this.child = null
    child?.kill()
    if (child) this.onStateChange?.()
    this.output = Buffer.alloc(0)
  }
}


/**
 * A fixed pool of independent host processes. Each worker owns its own
 * process-wide game singletons and serializes requests, so hypothetical
 * branches never share or mutate one another's game state.
 */
export class SpireNetHostPool {
  private readonly clients: SpireNetHostClient[]
  private readonly tails: Promise<void>[]
  private next = 0

  constructor(
    executable: string,
    vocabDirectory: string,
    size = 4,
    timeoutMs = 45_000,
    options: {
      gameDirectory?: string
      dotnetRoot?: string
      onWorkerCount?: (count: number) => void
      privateOutput?: boolean
      backgroundWork?: boolean
    } = {}
  ) {
    const count = Math.max(1, Math.min(8, Math.floor(size)))
    const changed = (): void => options.onWorkerCount?.(this.runningWorkerCount)
    this.clients = Array.from(
      { length: count },
      () =>
        new SpireNetHostClient(
          executable,
          vocabDirectory,
          timeoutMs,
          options.gameDirectory,
          options.dotnetRoot,
          changed,
          options.privateOutput ?? false,
          options.backgroundWork ?? false
        )
    )
    this.tails = this.clients.map(() => Promise.resolve())
    options.onWorkerCount?.(0)
  }

  run(request: HostRequest): Promise<SpireNetShadowSummary> {
    const index = this.next++ % this.clients.length
    const result = this.tails[index].then(() => this.clients[index]!.verifyReplay(request))
    this.tails[index] = result.then(() => undefined, () => undefined)
    return result
  }

  dispose(): Promise<void> {
    return Promise.all(this.clients.map(client => client.dispose().catch(error => {
      console.warn('[SpireNet] Failed to stop worker', error)
    }))).then(() => undefined)
  }

  get workerCount(): number {
    return this.clients.length
  }

  get runningWorkerCount(): number {
    return this.clients.filter((client) => client.isRunning).length
  }
}
