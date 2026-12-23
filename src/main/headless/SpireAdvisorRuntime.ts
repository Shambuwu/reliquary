import { stopProcess } from './stopProcess'
import { spawn, type ChildProcessByStdio } from 'child_process'
import type { Readable } from 'stream'
import { createServer, createConnection, type Socket } from 'net'
import { existsSync } from 'fs'

export interface SpireAdvisorHistoryFrame {
  obs_hash?: string
  frame: string
  step_id: number
  action: number
}

export interface SpireAdvisorAction {
  row: number
  prob: number
  logit: number
  delta_logit: number
  banned: boolean
}

export interface SpireAdvisorInference {
  ok: boolean
  id?: number
  error?: string
  reset_flags?: number
  pwin?: number
  value?: number
  floors_pred?: number
  hp_pred?: number | null
  entropy?: number
  entropy_norm?: number
  n_actions?: number
  actions?: SpireAdvisorAction[]
  model?: string
  model_file?: string
  model_character?: string | null
  model_is_dread?: boolean
  frame_character?: string | null
  frame_is_dread?: boolean | null
  character_mismatch?: boolean
  mode_mismatch?: boolean
  infer_ms?: number
  encode_ms?: number
  auto_switch_error?: string | null
}

interface SpireAdvisorHello {
  ok?: boolean
  server?: string
  reset_flags?: number
  model?: { character?: string | null; ckpt_path?: string }
  model_character?: string | null
  model_file?: string
  model_is_dread?: boolean
  auto_switch_error?: string | null
  error?: string
}

const MAX_MESSAGE_BYTES = 4 * 1024 * 1024
const STARTUP_TIMEOUT_MS = 180_000
const REQUEST_TIMEOUT_MS = 90_000

function normalizeCharacterName(value: string | null | undefined): string {
  const up = (value ?? '').trim().toUpperCase()
  const aliases: Record<string, string> = {
    ROBOT: 'DEFECT',
    THE_DEFECT: 'DEFECT',
    NECRO: 'NECROBINDER',
    THE_NECROBINDER: 'NECROBINDER',
    THE_SILENT: 'SILENT',
    THE_IRONCLAD: 'IRONCLAD',
    WARRIOR: 'IRONCLAD',
    THE_FOOL: 'FOOL',
    THE_REGENT: 'REGENT'
  }
  return aliases[up] ?? up.replace(/[^A-Z0-9]/g, '')
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function reserveLoopbackPort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  const port = address && typeof address === 'object' ? address.port : 0
  await new Promise<void>(resolve => server.close(() => resolve()))
  if (!port) throw new Error('Could not reserve a local SpireAdvisor TCP port.')
  return port
}

/**
 * Managed SpireAdvisor v1.9.0 sidecar. It runs the official pretrained
 * SpireNet inference stack and never trains or modifies checkpoint weights.
 */
export class SpireAdvisorRuntime {
  private child: ChildProcessByStdio<null, Readable, Readable> | null = null
  private port = 0
  private nextRequestId = 1
  private starting: Promise<SpireAdvisorHello> | null = null
  private helloCache: SpireAdvisorHello | null = null
  private outputTail = ''
  private stopping = false

  constructor(
    private readonly startScript: string,
    private readonly modelsDirectory: string,
    private readonly vocabDirectory: string
  ) {}

  get isRunning(): boolean {
    return this.child !== null && this.child.exitCode === null && !this.child.killed
  }

  get resetFlags(): number | null {
    return typeof this.helloCache?.reset_flags === 'number' ? this.helloCache.reset_flags : null
  }

  async ensureStarted(): Promise<SpireAdvisorHello> {
    if (this.stopping) throw new Error('SpireAdvisor is shutting down.')
    if (this.helloCache && this.isRunning) return this.helloCache
    if (this.starting) return this.starting
    this.starting = this.startInternal()
    try {
      return await this.starting
    } finally {
      this.starting = null
    }
  }

  private async startInternal(): Promise<SpireAdvisorHello> {
    if (process.platform !== 'win32') {
      throw new Error('The managed SpireAdvisor runtime is currently supported on Windows only.')
    }
    if (!existsSync(this.startScript)) {
      throw new Error('The SpireAdvisor inference server files are missing. Repair the SpireNet installation.')
    }
    if (!existsSync(this.modelsDirectory)) {
      throw new Error('The SpireNet checkpoint directory is missing. Download the pretrained models first.')
    }
    if (!existsSync(this.vocabDirectory)) {
      throw new Error('The v2.2 SpireNet vocabulary is missing. Repair the SpireNet host installation.')
    }

    this.previous = null
    this.port = await reserveLoopbackPort()
    if (this.stopping) throw new Error('SpireAdvisor is shutting down.')
    this.outputTail = ''
    const args = [
      '-NoProfile',
      '-ExecutionPolicy', 'Bypass',
      '-File', this.startScript,
      '-ModelsDir', this.modelsDirectory,
      '-VocabDir', this.vocabDirectory,
      '-Port', String(this.port),
      '-Bind', '127.0.0.1',
      '-Device', 'auto',
      '-RulesMode', 'ckpt',
      '-NoUxGuard',
      '-ParentPid', String(process.pid)
    ]
    const child = spawn('powershell.exe', args, {
      cwd: this.vocabDirectory,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    this.child = child
    this.helloCache = null

    const appendOutput = (chunk: Buffer): void => {
      const value = chunk.toString('utf8')
      this.outputTail = (this.outputTail + value).slice(-12_000)
      for (const line of value.split(/\r?\n/).map(x => x.trim()).filter(Boolean)) {
        console.log('[SpireAdvisor] ' + line.slice(0, 1000))
      }
    }
    child.stdout.on('data', appendOutput)
    child.stderr.on('data', appendOutput)
    child.on('error', error => {
      this.outputTail = (this.outputTail + '\n' + error.message).slice(-12_000)
    })
    child.on('close', () => {
      if (this.child === child) {
        this.child = null
        this.helloCache = null
      }
    })

    const deadline = Date.now() + STARTUP_TIMEOUT_MS
    let lastError = 'not listening yet'
    while (Date.now() < deadline) {
      if (this.stopping) throw new Error('SpireAdvisor is shutting down.')
      if (child.exitCode !== null || child.killed) {
        throw new Error('SpireAdvisor inference server exited during startup: ' + this.outputTail.slice(-2400))
      }
      try {
        const hello = await this.exchange({ op: 'hello', client: 'Reliquary' }) as unknown as SpireAdvisorHello
        if (hello.ok === true && typeof hello.server === 'string' && hello.server.startsWith('advisor/')) {
          if (!Number.isInteger(hello.reset_flags) || (hello.reset_flags as number) <= 0) {
            throw new Error('SpireAdvisor returned invalid checkpoint reset flags.')
          }
          this.helloCache = hello
          return hello
        }
        lastError = typeof hello.error === 'string' ? hello.error : 'unexpected hello response'
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error)
      }
      await delay(500)
    }

    await this.stopChild()
    throw new Error('SpireAdvisor inference server did not become ready: ' + lastError + '. ' + this.outputTail.slice(-2400))
  }

  private selected: SpireAdvisorHello | null = null

  async selectCharacterModel(character: string): Promise<SpireAdvisorHello> {
    const requested = normalizeCharacterName(character)
    const supported = new Set(['IRONCLAD', 'SILENT', 'DEFECT', 'REGENT', 'NECROBINDER', 'FOOL'])
    if (!supported.has(requested)) {
      throw new Error('No released SpireNet v2.2 checkpoint is mapped for character "' + character + '".')
    }

    const hello = await this.ensureStarted()
    if (hello === this.selected && normalizeCharacterName(hello.model_character ?? hello.model?.character) === requested) {
      return hello
    }
    this.selected = null
    const response = await this.exchange({
      op: 'select_model',
      model: 'auto',
      character: requested,
      game_mode: 'Standard'
    }) as unknown as SpireAdvisorHello

    const selected = normalizeCharacterName(response.model_character ?? response.model?.character)
    if (response.ok !== true) {
      throw new Error('SpireAdvisor could not select the ' + requested + ' checkpoint: ' + String(response.error ?? 'unknown error'))
    }
    if (selected !== requested) {
      throw new Error(
        'SpireAdvisor did not select the requested ' + requested + ' checkpoint. ' +
        'Selected: ' + (response.model_file ?? selected ?? 'unknown') + '. ' +
        String(response.auto_switch_error ?? 'The matching pretrained model may be missing.')
      )
    }
    if (response.model_is_dread === true) {
      throw new Error('SpireNet v2.2 standard-mode checkpoints cannot advise on Dread runs.')
    }
    if (!Number.isInteger(response.reset_flags) || (response.reset_flags as number) <= 0) {
      throw new Error('The selected ' + requested + ' checkpoint did not provide valid OBS reset flags.')
    }

    this.selected = response
    this.helloCache = response
    return response
  }

  // Within one serialized planning pass, carry recurrent state forward only
  // when the new replay extends the exact observation/action prefix by one.
  private previous: { game: string; prefix: string; hash: string } | null = null

  async endReplay(game: string): Promise<void> {
    if (this.previous?.game !== game) return
    this.previous = null
    try { await this.exchange({ op: 'reset', game }) } catch { /* stopping */ }
  }

  async inferReplay(
    gameId: string,
    history: SpireAdvisorHistoryFrame[],
    finalFrameBase64: string,
    decisionHash?: string
  ): Promise<SpireAdvisorInference> {
    const hello = await this.ensureStarted()
    const resetFlags = hello.reset_flags as number
    if (!finalFrameBase64) throw new Error('SpireNet host did not return the current OBS frame.')
    if (!Array.isArray(history) || history.length > 512) {
      throw new Error('SpireNet replay history is invalid or exceeds 512 decisions.')
    }

    const rows = history.map(item => [item.obs_hash, item.step_id, item.action])
    const last = history.at(-1)
    const append = !!last && !!last.obs_hash && this.previous?.game === gameId &&
      this.previous.hash === last.obs_hash && this.previous.prefix === JSON.stringify(rows.slice(0, -1))
    this.previous = null
    if (!append) {
      const reset = await this.exchange({ op: 'reset', game: gameId })
      if (reset.ok !== true) throw new Error('SpireAdvisor could not reset the replay session: ' + String(reset.error ?? 'unknown error'))
    }
    let previousAction = append ? last!.action : -1
    let previousStepId: number | null = append ? last!.step_id : null
    try {
      for (let index = append ? history.length : 0; index < history.length; index++) {
        const item = history[index]!
        if (!item.frame || !Number.isInteger(item.step_id) || !Number.isInteger(item.action) || item.action < 0) {
          throw new Error('SpireNet replay history contains an invalid decision at index ' + index + '.')
        }
        const frame = Buffer.from(item.frame, 'base64')
        const response = await this.exchange({
          op: 'infer',
          id: this.nextRequestId++,
          game: gameId,
          prev_action: previousAction,
          ...(previousStepId === null ? {} : { prev_step_id: previousStepId }),
          reset_flags: resetFlags,
          peek: false
        }, frame)
        if (response.ok !== true) {
          throw new Error('SpireAdvisor rejected replay history frame ' + index + ': ' + String(response.error ?? response.auto_switch_error ?? 'unknown error'))
        }
        previousAction = item.action
        previousStepId = item.step_id
      }

      const finalResponse = await this.exchange({
        op: 'infer',
        id: this.nextRequestId++,
        game: gameId,
        prev_action: previousAction,
        ...(previousStepId === null ? {} : { prev_step_id: previousStepId }),
        reset_flags: resetFlags,
        peek: false
      }, Buffer.from(finalFrameBase64, 'base64')) as unknown as SpireAdvisorInference

      if (finalResponse.ok !== true) {
        throw new Error('SpireAdvisor rejected the current observation: ' + String(finalResponse.error ?? finalResponse.auto_switch_error ?? 'unknown error'))
      }
      if (!Array.isArray(finalResponse.actions) || !Number.isInteger(finalResponse.n_actions)) {
        throw new Error('SpireAdvisor returned no legal-action probability distribution.')
      }
      if (finalResponse.character_mismatch) {
        throw new Error('SpireAdvisor selected a checkpoint for a different character.')
      }
      if (finalResponse.mode_mismatch || finalResponse.frame_is_dread === true || finalResponse.model_is_dread === true) {
        throw new Error('SpireNet v2.2 standard-mode checkpoints cannot advise on Dread combat.')
      }
      const selectedCharacter = normalizeCharacterName(finalResponse.model_character)
      const observedCharacter = normalizeCharacterName(finalResponse.frame_character)
      if (selectedCharacter && observedCharacter && selectedCharacter !== observedCharacter) {
        throw new Error('The selected pretrained checkpoint does not match the character in the current OBS frame.')
      }
      if (decisionHash && history.every(item => item.obs_hash)) {
        this.previous = { game: gameId, prefix: JSON.stringify(rows), hash: decisionHash }
      }
      return finalResponse
    } finally {
      if (!this.previous) {
        try { await this.exchange({ op: 'reset', game: gameId }) } catch { /* stopping */ }
      }
    }
  }

  async disposeAndWait(): Promise<void> {
    this.stopping = true
    await this.stopChild()
  }

  private closing: Promise<void> | null = null

  private async stopChild(): Promise<void> {
    if (this.closing) return this.closing
    const child = this.child
    this.child = null
    this.helloCache = null
    this.closing = stopProcess(child, true)
    try { await this.closing } finally { this.closing = null }
  }

  private exchange(
    header: Record<string, unknown>,
    frame = Buffer.alloc(0)
  ): Promise<Record<string, unknown>> {
    if (!this.port || this.stopping) return Promise.reject(new Error('SpireAdvisor is not running.'))
    const json = Buffer.from(JSON.stringify(header), 'utf8')
    const payloadLength = 4 + json.length + frame.length
    if (payloadLength > MAX_MESSAGE_BYTES) {
      return Promise.reject(new Error('SpireAdvisor request exceeds the 4 MiB protocol limit.'))
    }
    const packet = Buffer.allocUnsafe(4 + payloadLength)
    packet.writeUInt32LE(payloadLength, 0)
    packet.writeUInt32LE(json.length, 4)
    json.copy(packet, 8)
    frame.copy(packet, 8 + json.length)

    return new Promise((resolve, reject) => {
      const socket: Socket = createConnection({ host: '127.0.0.1', port: this.port })
      let buffer = Buffer.alloc(0)
      let settled = false
      const finish = (error?: Error, value?: Record<string, unknown>): void => {
        if (settled) return
        settled = true
        socket.destroy()
        if (error) reject(error)
        else resolve(value!)
      }
      socket.setTimeout(REQUEST_TIMEOUT_MS, () => finish(new Error('SpireAdvisor request timed out.')))
      socket.on('connect', () => socket.write(packet))
      socket.on('data', (chunk: Buffer) => {
        buffer = buffer.length ? Buffer.concat([buffer, chunk]) : Buffer.from(chunk)
        if (buffer.length < 4) return
        const length = buffer.readUInt32LE(0)
        if (length <= 0 || length > MAX_MESSAGE_BYTES) {
          finish(new Error('SpireAdvisor returned an invalid response length: ' + length))
          return
        }
        if (buffer.length < 4 + length) return
        try {
          const value = JSON.parse(buffer.subarray(4, 4 + length).toString('utf8')) as Record<string, unknown>
          finish(undefined, value)
        } catch (error) {
          finish(new Error('Could not decode SpireAdvisor response JSON: ' + String(error)))
        }
      })
      socket.on('error', error => finish(new Error('SpireAdvisor connection failed: ' + error.message)))
      socket.on('close', () => {
        if (!settled) finish(new Error('SpireAdvisor closed the connection before replying.'))
      })
    })
  }
}
