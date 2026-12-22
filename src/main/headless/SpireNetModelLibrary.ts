import { createHash } from 'crypto'
import { createReadStream, createWriteStream, existsSync } from 'fs'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'fs/promises'
import { join } from 'path'
import { Readable, Transform } from 'stream'
import { pipeline } from 'stream/promises'
import type { SpireNetModelLibraryState, SpireNetModelFileState } from '@shared/types'

interface ModelAsset {
  character: string
  filename: string
  sizeBytes: number
  sha256: string
}

const RELEASE = 'v2.2'
const MODEL_ASSETS: readonly ModelAsset[] = [
  {
    character: 'Defect',
    filename: 'DEFECT-s48d12-h15-v104813-ema.pt',
    sizeBytes: 111560593,
    sha256: '7ccd0b179b1835032d69410c169a5781e6501cc06481e1cb747172b28cf1225f'
  },
  {
    character: 'Fool',
    filename: 'FOOL-s44fr4-h15-v255133-ema.pt',
    sizeBytes: 81809003,
    sha256: '579f2cad5bc2076ba39a35d7050fe924ad33d67e2e74370f56037322ac9d52c0'
  },
  {
    character: 'Ironclad',
    filename: 'IRONCLAD-s49r4-h18-v97070-ema.pt',
    sizeBytes: 81839619,
    sha256: 'c79ee4cafc1fa5939378eabb4855670184c4fb885fea640bbd6e367475a60222'
  },
  {
    character: 'Necrobinder',
    filename: 'NECROBINDER-s50r4-h12-v107696-ema.pt',
    sizeBytes: 81693321,
    sha256: 'db5b4ef330d0ef63f8ec53ec2eb7ad482ee8f5698b85a9b84c4bf5827fd02b6b'
  },
  {
    character: 'Regent',
    filename: 'REGENT-s58r4-h15-v64618-ema.pt',
    sizeBytes: 81504409,
    sha256: 'd8a02d6ed8370731739ac248924414367459fa8af1c27417aafcd4839eafd2b7'
  },
  {
    character: 'Silent',
    filename: 'SILENT-s59r4-h18-v244774-ema.pt',
    sizeBytes: 81661535,
    sha256: 'a9637cc156e593df3516bb838cb0419f587d638efc31b201f68efeeb9175c96c'
  }
] as const

const TOTAL_BYTES = MODEL_ASSETS.reduce((sum, asset) => sum + asset.sizeBytes, 0)
const hashMarker = (asset: ModelAsset): string => asset.sha256 + ' ' + asset.sizeBytes + '\n'

function emptyFileState(asset: ModelAsset): SpireNetModelFileState {
  return {
    character: asset.character,
    filename: asset.filename,
    sizeBytes: asset.sizeBytes,
    downloadedBytes: 0,
    status: 'missing',
    error: null
  }
}

function summarize(
  directory: string,
  files: SpireNetModelFileState[],
  status?: SpireNetModelLibraryState['status'],
  error: string | null = null
): SpireNetModelLibraryState {
  const installedBytes = files.reduce(
    (sum, file) => sum + (file.status === 'ready' ? file.sizeBytes : 0),
    0
  )
  const downloadedBytes = files.reduce((sum, file) => sum + file.downloadedBytes, 0)
  const readyCount = files.filter((file) => file.status === 'ready').length
  const hasErrors = files.some((file) => file.status === 'error')
  const resolvedStatus = status ?? (
    readyCount === files.length ? 'ready' : hasErrors ? 'error' : readyCount > 0 ? 'partial' : 'missing'
  )
  return {
    release: RELEASE,
    directory,
    status: resolvedStatus,
    files,
    totalBytes: TOTAL_BYTES,
    installedBytes,
    downloadedBytes,
    progressPercent: Math.floor((downloadedBytes / TOTAL_BYTES) * 100),
    updatedAt: Date.now(),
    error
  }
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk as Buffer)
  }
  return hash.digest('hex')
}

/**
 * Downloads the six published Standard-mode SpireNet v2.2 EMA checkpoints.
 * Files are written to .download temp paths and become visible only after
 * their exact byte count and SHA-256 have been verified.
 */
export class SpireNetModelLibrary {
  private state: SpireNetModelLibraryState
  private downloadPromise: Promise<void> | null = null

  constructor(
    private readonly directory: string,
    private readonly onChange: () => void
  ) {
    this.state = summarize(
      directory,
      MODEL_ASSETS.map(emptyFileState),
      'checking'
    )
  }

  snapshot(): SpireNetModelLibraryState {
    return {
      ...this.state,
      files: this.state.files.map((file) => ({ ...file }))
    }
  }

  async initialize(): Promise<void> {
    await mkdir(this.directory, { recursive: true })
    const files: SpireNetModelFileState[] = []
    for (const asset of MODEL_ASSETS) {
      files.push(await this.inspectAsset(asset))
    }
    this.state = summarize(this.directory, files)
    this.emit()
  }

  async downloadAll(): Promise<void> {
    if (this.downloadPromise) return this.downloadPromise
    this.downloadPromise = this.downloadMissing()
    try {
      await this.downloadPromise
    } finally {
      this.downloadPromise = null
    }
  }

  private async inspectAsset(asset: ModelAsset): Promise<SpireNetModelFileState> {
    const path = join(this.directory, asset.filename)
    if (!existsSync(path)) return emptyFileState(asset)

    try {
      const info = await stat(path)
      if (info.size !== asset.sizeBytes) {
        return {
          ...emptyFileState(asset),
          status: 'error',
          error: 'File size mismatch: expected ' + asset.sizeBytes + ' bytes, found ' + info.size + '.'
        }
      }

      const markerPath = path + '.sha256'
      let marker = ''
      try {
        marker = await readFile(markerPath, 'utf8')
      } catch {
        // Existing manually-installed files are verified below and get a marker.
      }
      if (marker === hashMarker(asset)) {
        return { ...emptyFileState(asset), status: 'ready', downloadedBytes: asset.sizeBytes }
      }

      const actualHash = await hashFile(path)
      if (actualHash !== asset.sha256) {
        return {
          ...emptyFileState(asset),
          status: 'error',
          error: 'SHA-256 mismatch. Download this model again to repair it.'
        }
      }
      await writeFile(markerPath, hashMarker(asset), 'utf8')
      return { ...emptyFileState(asset), status: 'ready', downloadedBytes: asset.sizeBytes }
    } catch (error) {
      return {
        ...emptyFileState(asset),
        status: 'error',
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }

  private async downloadMissing(): Promise<void> {
    const files = this.state.files.map((file) => ({ ...file }))
    this.state = summarize(this.directory, files, 'downloading')
    this.emit()

    try {
      for (const asset of MODEL_ASSETS) {
        const index = files.findIndex((file) => file.filename === asset.filename)
        if (index < 0 || files[index]!.status === 'ready') continue

        files[index] = {
          ...emptyFileState(asset),
          status: 'downloading'
        }
        this.state = summarize(this.directory, files, 'downloading')
        this.emit()
        await this.downloadAsset(asset, (downloadedBytes) => {
          files[index] = {
            ...files[index]!,
            downloadedBytes,
            status: 'downloading',
            error: null
          }
          this.state = summarize(this.directory, files, 'downloading')
          this.emit()
        })
        files[index] = {
          ...emptyFileState(asset),
          downloadedBytes: asset.sizeBytes,
          status: 'ready'
        }
        this.state = summarize(this.directory, files, 'downloading')
        this.emit()
      }

      this.state = summarize(this.directory, files)
      this.emit()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const active = files.find((file) => file.status === 'downloading')
      if (active) {
        const index = files.findIndex((file) => file.filename === active.filename)
        files[index] = { ...active, status: 'error', error: message }
      }
      this.state = summarize(this.directory, files, 'error', message)
      this.emit()
    }
  }

  private async downloadAsset(
    asset: ModelAsset,
    onProgress: (downloadedBytes: number) => void
  ): Promise<void> {
    const destination = join(this.directory, asset.filename)
    const temporary = destination + '.download'
    const markerPath = destination + '.sha256'
    await rm(temporary, { force: true })

    const url = 'https://github.com/YuuLuo/SpireNet/releases/download/' + RELEASE + '/' + asset.filename
    const response = await fetch(url, { redirect: 'follow' })
    if (!response.ok) {
      throw new Error('Could not download ' + asset.filename + ': HTTP ' + response.status + '.')
    }
    if (!response.body) {
      throw new Error('The download for ' + asset.filename + ' did not return a response body.')
    }

    const hash = createHash('sha256')
    let downloadedBytes = 0
    let lastReportedBytes = 0
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        hash.update(chunk)
        downloadedBytes += chunk.length
        if (downloadedBytes - lastReportedBytes >= 1024 * 1024 || downloadedBytes === asset.sizeBytes) {
          lastReportedBytes = downloadedBytes
          onProgress(downloadedBytes)
        }
        callback(null, chunk)
      }
    })

    try {
      await pipeline(
        Readable.fromWeb(response.body as unknown as import('node:stream/web').ReadableStream),
        meter,
        createWriteStream(temporary, { flags: 'w' })
      )
      if (downloadedBytes !== asset.sizeBytes) {
        throw new Error(
          asset.filename + ' has the wrong size: expected ' + asset.sizeBytes +
          ', received ' + downloadedBytes + ' bytes.'
        )
      }
      const actualHash = hash.digest('hex')
      if (actualHash !== asset.sha256) {
        throw new Error(asset.filename + ' failed SHA-256 verification. The file was discarded.')
      }

      await rm(destination, { force: true })
      await rename(temporary, destination)
      await writeFile(markerPath, hashMarker(asset), 'utf8')
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined)
      throw error
    }
  }

  private emit(): void {
    this.onChange()
  }
}
