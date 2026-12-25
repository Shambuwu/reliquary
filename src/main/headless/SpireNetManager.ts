import { stopProcess } from './stopProcess'
import { spawn, type ChildProcessByStdio } from 'child_process'
import type { Readable } from 'stream'
import { createHash } from 'crypto'
import { existsSync } from 'fs'
import { mkdir, readFile, readdir, writeFile } from 'fs/promises'
import { homedir } from 'os'
import { dirname, join } from 'path'
import { dialog } from 'electron'
import type { SpireNetRuntimeState } from '@shared/types'
import { SpireNetModelLibrary } from './SpireNetModelLibrary'

interface GameProfile {
  version: 'v0.111.1' | 'v0.115.0'
  commit: string
  sha256: string
}

interface SpireNetConfig {
  gameDir: string | null
}

interface InstalledProfile {
  engine: string
  gameVersion: string
  gameCommit: string
  sts2Sha256: string
  localizationSha256: string
  hostGameDir: string
  hostExecutable: string
  dotnetRoot?: string
  installedAt: string
  multiplayerPrefix?: boolean
}

const SUPPORTED: Record<string, GameProfile> = {
  'v0.111.1': {
    version: 'v0.111.1',
    commit: 'cc1f9462',
    sha256: '3fb1fa1bf0249087b706a5d0f062a60579e2f5b08df4ee477ddd6f2607f654d5'
  },
  'v0.115.0': {
    version: 'v0.115.0',
    commit: '5b7e59a8',
    sha256: '395dc11003ea6abed934d9ce13cec62c151715b30399a0d7805978a4e3bdbbf0'
  }
}

export class SpireNetManager {
  private readonly configPath: string
  private readonly setupRoot: string
  private readonly hostDirectory: string
  private readonly workDirectory: string
  private readonly toolDirectory: string
  private readonly bundledHostDirectory: string
  private readonly modelLibrary: SpireNetModelLibrary
  private readonly policyDirectory: string
  private config: SpireNetConfig = { gameDir: null }
  private installedProfile: InstalledProfile | null = null
  private buildProcess: ChildProcessByStdio<null, Readable, Readable> | null = null
  private state: SpireNetRuntimeState = {
    status: 'checking',
    detail: 'Checking SpireNet installation.',
    progress: null,
    progressPercent: 0,
    gameDir: null,
    gameVersion: null,
    gameCommit: null,
    hostGameVersion: null,
    hostGameCommit: null,
    hostAvailable: false,
    hostRunningWorkers: 0,
    hostWorkerCount: 0,
    updatedAt: Date.now(),
    error: null
  }

  constructor(
    private readonly userData: string,
    private readonly resourcesPath: string,
    private readonly appPath: string,
    private readonly packaged: boolean,
    private readonly onChange: (state: SpireNetRuntimeState) => void
  ) {
    this.configPath = join(userData, 'spire-net', 'config.json')
    this.setupRoot = this.packaged ? join(resourcesPath, 'SpireNetSetup') : appPath
    this.hostDirectory = join(userData, 'spire-net', 'host')
    this.workDirectory = join(userData, 'spire-net', 'work')
    this.toolDirectory = join(userData, 'spire-net', 'toolchain')
    this.policyDirectory = join(userData, 'spire-net', 'policy')
    this.bundledHostDirectory = packaged
      ? join(resourcesPath, 'resources', 'SpireNet')
      : join(appPath, 'resources', 'SpireNet')
    this.modelLibrary = new SpireNetModelLibrary(
      join(userData, 'spire-net', 'models'),
      () => this.emit()
    )
  }

  get gameDir(): string | null {
    return this.state.gameDir
  }

  get supportsMultiplayerPrefix(): boolean {
    return this.installedProfile?.multiplayerPrefix === true &&
      this.installedProfile.gameVersion === 'v0.115.0' && this.installedProfile.gameCommit === '5b7e59a8'
  }

  get gameHostDirectory(): string | null {
    return this.installedProfile?.hostGameDir ?? null
  }

  get hostDir(): string {
    if (this.hasHost(this.hostDirectory)) return this.hostDirectory
    if (this.hasHost(this.bundledHostDirectory)) return this.bundledHostDirectory
    return this.hostDirectory
  }

  get dotnetRoot(): string {
    return this.installedProfile?.dotnetRoot ?? join(this.toolDirectory, 'dotnet')
  }

  get modelDirectory(): string {
    return join(this.userData, 'spire-net', 'models')
  }

  get policyServerScript(): string {
    return join(this.policyDirectory, 'server', 'start_server.ps1')
  }

  get vocabularyDirectory(): string {
    // SpireAdvisor's mutable sidecar data lives outside SpireNet's immutable host dist.
    return join(this.policyDirectory, 'vocab')
  }

  snapshot(): SpireNetRuntimeState {
    return { ...this.state, modelLibrary: this.modelLibrary.snapshot() }
  }

  private disposed = false

  dispose(): Promise<void> {
    this.disposed = true
    const child = this.buildProcess
    this.buildProcess = null
    return stopProcess(child, true)
  }

  async initialize(): Promise<void> {
    await mkdir(join(this.userData, 'spire-net'), { recursive: true })
    await this.modelLibrary.initialize()
    try {
      const parsed = JSON.parse(await readFile(this.configPath, 'utf8')) as SpireNetConfig
      if (typeof parsed.gameDir === 'string') this.config.gameDir = parsed.gameDir
    } catch {
      // First launch or a deleted config. Steam auto-detection below is the fallback.
    }

    let game = this.config.gameDir ? await this.inspectGame(this.config.gameDir) : null
    if (!game) {
      const discovered = await this.findSteamGame()
      if (discovered) {
        game = discovered
        this.config.gameDir = discovered.path
        await this.saveConfig()
      }
    }
    this.installedProfile = await this.readInstalledProfile()
    this.refreshState(game?.path ?? this.config.gameDir ?? null, game?.profile ?? null)
  }

  setWorkerCount(count: number): void {
    const next = Math.max(0, Math.min(8, Math.floor(count)))
    if (next === this.state.hostRunningWorkers) return
    this.state = { ...this.state, hostRunningWorkers: next, updatedAt: Date.now() }
    this.emit()
  }

  async downloadModels(): Promise<SpireNetRuntimeState> {
    await this.modelLibrary.downloadAll()
    return this.snapshot()
  }

  async chooseGameDirectory(): Promise<SpireNetRuntimeState> {
    const result = await dialog.showOpenDialog({
      title: 'Select the Slay the Spire 2 installation folder',
      buttonLabel: 'Use this game folder',
      properties: ['openDirectory']
    })
    if (result.canceled || result.filePaths.length === 0) return this.snapshot()
    const inspected = await this.inspectGame(result.filePaths[0]!)
    if (!inspected) {
      this.setError(
        'That folder is not a supported Slay the Spire 2 installation. Choose the folder containing release_info.json and data_sts2_*.'
      )
      return this.snapshot()
    }
    this.config.gameDir = inspected.path
    await this.saveConfig()
    this.refreshState(inspected.path, inspected.profile)
    return this.snapshot()
  }

  async installOrRepair(): Promise<SpireNetRuntimeState> {
    if (this.buildProcess) return this.snapshot()
    if (process.platform !== 'win32') {
      this.setError('Automatic SpireNet setup is currently supported on Windows only.')
      return this.snapshot()
    }

    let inspected = this.config.gameDir ? await this.inspectGame(this.config.gameDir) : null
    if (!inspected) {
      const result = await dialog.showOpenDialog({
        title: 'Select the Slay the Spire 2 installation folder',
        buttonLabel: 'Build SpireNet for this game',
        properties: ['openDirectory']
      })
      if (result.canceled || result.filePaths.length === 0) return this.snapshot()
      inspected = await this.inspectGame(result.filePaths[0]!)
    }
    if (!inspected) {
      this.setError(
        'The selected folder does not match a supported public game profile. Reliquary currently supports v0.111.1 and v0.115.0 with their exact official assemblies.'
      )
      return this.snapshot()
    }

    this.config.gameDir = inspected.path
    await this.saveConfig()

    const setupScript = join(this.setupRoot, 'scripts', 'setup-spirenet.ps1')
    if (!existsSync(setupScript)) {
      this.setError('The SpireNet setup files are missing from this Reliquary installation.')
      return this.snapshot()
    }

    await mkdir(join(this.userData, 'spire-net'), { recursive: true })
    await mkdir(this.workDirectory, { recursive: true })
    await mkdir(this.toolDirectory, { recursive: true })
    this.state = {
      ...this.state,
      status: 'installing',
      detail: 'Starting the game-specific SpireNet setup.',
      progress: 'Checking build tools',
      progressPercent: 1,
      gameDir: inspected.path,
      gameVersion: inspected.profile.version,
      gameCommit: inspected.profile.commit,
      error: null,
      hostRunningWorkers: 0,
      updatedAt: Date.now()
    }
    this.emit()

    const args = [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      setupScript,
      '-GameDir',
      inspected.path,
      '-OutputDir',
      this.hostDirectory,
      '-WorkDir',
      this.workDirectory,
      '-ToolDir',
      this.toolDirectory,
      '-SetupRoot',
      this.setupRoot,
      '-PolicyDir',
      this.policyDirectory
    ]

    if (this.disposed) return this.snapshot()
    const child = spawn('powershell.exe', args, {
      cwd: this.setupRoot,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    this.buildProcess = child
    let stdoutTail = ''
    let stderrTail = ''
    let stdoutRemainder = ''
    let stderrRemainder = ''
    const consume = (chunk: Buffer, isError: boolean): void => {
      const text = chunk.toString('utf8')
      if (isError) stderrTail = (stderrTail + text).slice(-12_000)
      else stdoutTail = (stdoutTail + text).slice(-12_000)
      const accumulated = isError ? stderrRemainder + text : stdoutRemainder + text
      const combined = accumulated.split(/\r?\n/)
      const remainder = combined.pop() ?? ''
      if (isError) stderrRemainder = remainder
      else stdoutRemainder = remainder
      for (const line of combined.map((value) => value.trim()).filter(Boolean)) {
        if (line.startsWith('PROGRESS:')) {
          const payload = line.slice('PROGRESS:'.length)
          const match = /^(\d{1,3}):(.*)$/.exec(payload)
          const detail = match ? match[2]! : payload
          const reportedPercent = match ? Number(match[1]) : (this.state.progressPercent ?? 0)
          const percent = Math.max(this.state.progressPercent ?? 0, Math.max(0, Math.min(99, reportedPercent)))
          this.state = { ...this.state, progress: detail, progressPercent: percent, detail, updatedAt: Date.now() }
          this.emit()
        } else {
          console.log('[SpireNet setup] ' + line.slice(0, 1000))
        }
      }
    }
    child.stdout.on('data', (chunk: Buffer) => consume(chunk, false))
    child.stderr.on('data', (chunk: Buffer) => consume(chunk, true))
    child.on('error', (error) => {
      this.buildProcess = null
      this.setError('Could not start the SpireNet setup process: ' + error.message)
    })

    await new Promise<void>((resolve) => {
      child.once('close', (code, signal) => {
        if (this.buildProcess === child) this.buildProcess = null
        void this.finishBuild(code, signal, stdoutTail, stderrTail, inspected!).finally(resolve)
      })
    })
    return this.snapshot()
  }

  private async finishBuild(
    code: number | null,
    signal: NodeJS.Signals | null,
    stdout: string,
    stderr: string,
    inspected: { path: string; profile: GameProfile }
  ): Promise<void> {
    if (code !== 0) {
      const tail = stderr.trim() || stdout.trim()
      this.setError(
        'SpireNet setup failed' +
          (code === null ? ' (process ended without an exit code)' : ' (exit code ' + code + ')') +
          (signal ? ', signal ' + signal : '') +
          (tail ? ': ' + tail.slice(-1800) : '.')
      )
      return
    }

    this.installedProfile = await this.readInstalledProfile()
    if (
      !this.hasHost(this.hostDirectory) ||
      !this.installedProfile ||
      this.installedProfile.gameVersion !== inspected.profile.version ||
      this.installedProfile.gameCommit !== inspected.profile.commit ||
      this.installedProfile.sts2Sha256 !== inspected.profile.sha256 ||
      !existsSync(this.installedProfile.hostGameDir)
    ) {
      this.setError('SpireNet setup returned success, but the installed host failed its profile verification.')
      return
    }
    this.refreshState(inspected.path, inspected.profile)
    this.state = {
      ...this.state,
      status: 'ready',
      detail: 'SpireNet is installed for this exact game build. It starts automatically when a combat replay is ready.',
      progress: null,
      progressPercent: 100,
      error: null,
      updatedAt: Date.now()
    }
    this.emit()
  }

  private async inspectGame(path: string): Promise<{ path: string; profile: GameProfile } | null> {
    try {
      const root = path
      const info = JSON.parse(await readFile(join(root, 'release_info.json'), 'utf8')) as {
        version?: string
        commit?: string
      }
      const profile = info.version ? SUPPORTED[info.version] : undefined
      if (!profile || info.commit !== profile.commit) return null
      const dirs = (await readdir(root, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory() && entry.name.startsWith('data_sts2_'))
        .map((entry) => entry.name)
      if (dirs.length !== 1) return null
      const dataDir = join(root, dirs[0]!)
      const dll = await readFile(join(dataDir, 'sts2.dll'))
      const sha = createHash('sha256').update(dll).digest('hex')
      if (sha !== profile.sha256) return null
      if (!existsSync(join(root, 'SlayTheSpire2.pck'))) return null
      return { path: root, profile }
    } catch {
      return null
    }
  }

  private async findSteamGame(): Promise<{ path: string; profile: GameProfile } | null> {
    const steamRoots = new Set<string>()
    const programFilesX86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'
    const programFiles = process.env['ProgramFiles'] ?? 'C:\\Program Files'
    const localAppData = process.env['LOCALAPPDATA'] ?? join(homedir(), 'AppData', 'Local')
    steamRoots.add(join(programFilesX86, 'Steam'))
    steamRoots.add(join(programFiles, 'Steam'))
    steamRoots.add(join(localAppData, 'Steam'))

    const libraries = new Set<string>(steamRoots)
    for (const root of steamRoots) {
      try {
        const vdf = await readFile(join(root, 'steamapps', 'libraryfolders.vdf'), 'utf8')
        for (const match of vdf.matchAll(/"path"\s+"([^"]+)"/g)) {
          libraries.add(match[1]!.replace(/\\\\/g, '\\'))
        }
      } catch {
        // A missing Steam library file just means this root was not active.
      }
    }

    for (const library of libraries) {
      const candidate = join(library, 'steamapps', 'common', 'Slay the Spire 2')
      const inspected = await this.inspectGame(candidate)
      if (inspected) return inspected
    }
    return null
  }

  private async readInstalledProfile(): Promise<InstalledProfile | null> {
    for (const directory of [this.hostDirectory, this.bundledHostDirectory]) {
      // The adjacent sidecar is preferred because SpireNet's dist manifest
      // rejects any unmanifested file placed beside SpireHost.exe. The in-dir
      // path remains as a compatibility fallback for pre-0.10.48 installations.
      const profilePaths = [
        join(dirname(directory), 'reliquary-profile.json'),
        join(directory, 'reliquary-profile.json')
      ]
      for (const profilePath of profilePaths) {
        try {
          const profileText = await readFile(profilePath, 'utf8')
          // Windows PowerShell 5.1's Set-Content -Encoding utf8 writes a UTF-8 BOM.
          // JSON.parse rejects that leading marker, so tolerate it for installed profiles.
          const info = JSON.parse(profileText.replace(/^\uFEFF/, '')) as InstalledProfile
          if (
            typeof info.hostGameDir === 'string' &&
            typeof info.gameVersion === 'string' &&
            typeof info.gameCommit === 'string' &&
            typeof info.sts2Sha256 === 'string' &&
            existsSync(info.hostGameDir) &&
            this.hasHost(directory)
          ) {
            return info
          }
        } catch {
          // Try the next sidecar/legacy path or the other host location.
        }
      }
    }
    return null
  }

  private hasHost(directory: string): boolean {
    return (
      existsSync(join(directory, 'SpireHost.exe')) &&
      existsSync(join(directory, 'vocab', 'vocab.json')) &&
      existsSync(join(directory, 'dist.json'))
    )
  }

  private refreshState(gameDir: string | null, profile: GameProfile | null): void {
    const hostAvailable = this.installedProfile !== null &&
      (this.hasHost(this.hostDirectory) || this.hasHost(this.bundledHostDirectory))
    const hostMatchesGame = !!profile &&
      this.installedProfile?.gameVersion === profile.version &&
      this.installedProfile?.gameCommit === profile.commit &&
      this.installedProfile?.sts2Sha256 === profile.sha256
    const ready = hostAvailable && hostMatchesGame
    this.state = {
      status: ready ? 'ready' : profile ? 'not-installed' : 'unsupported',
      detail: ready
        ? 'SpireNet is installed for the detected game build.'
        : profile
          ? 'SpireNet has not been built for the detected game installation yet.'
          : 'Select a supported Slay the Spire 2 game folder to prepare SpireNet.',
      progress: null,
      progressPercent: undefined,
      gameDir,
      gameVersion: profile?.version ?? null,
      gameCommit: profile?.commit ?? null,
      hostGameVersion: this.installedProfile?.gameVersion ?? null,
      hostGameCommit: this.installedProfile?.gameCommit ?? null,
      hostAvailable,
      hostRunningWorkers: this.state.hostRunningWorkers,
      hostWorkerCount: 3,
      updatedAt: Date.now(),
      error: null
    }
    this.emit()
  }

  private setError(message: string): void {
    this.state = {
      ...this.state,
      status: 'error',
      detail: message,
      progress: null,
      progressPercent: undefined,
      error: message,
      updatedAt: Date.now()
    }
    this.emit()
  }

  private emit(): void {
    this.onChange(this.snapshot())
  }

  private async saveConfig(): Promise<void> {
    await writeFile(this.configPath, JSON.stringify(this.config, null, 2) + '\n', 'utf8')
  }
}
