import { useEffect, useState } from 'react'
import styled from 'styled-components'
import type { SpireNetRuntimeState } from '@shared/types'
import { useIpc } from '../hooks/useIpc'
import { Button, Card, CardTitle, Mono, Pip, Row, RowAside, RowDesc, RowLabel, RowMain, Section, SectionHead, SectionNote, SectionTitle, Spinner } from './ui'

const PROFILES = [
  { version: 'v0.115.0', label: 'Public beta', commit: '5b7e59a8' },
  { version: 'v0.111.1', label: 'Public stable', commit: 'cc1f9462' }
] as const

function tone(state: SpireNetRuntimeState | null): 'ok' | 'warn' | 'bad' | 'idle' {
  if (!state) return 'idle'
  if (state.status === 'ready') return 'ok'
  if (state.status === 'installing' || state.status === 'not-installed') return 'warn'
  if (state.status === 'unsupported' || state.status === 'error') return 'bad'
  return 'idle'
}

function formatMiB(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1) + ' MiB'
}


export function SpireNet(): JSX.Element {
  const advisor = useIpc('sts2.headlessAdvisor')
  const [runtime, setRuntime] = useState<SpireNetRuntimeState | null>(null)

  useEffect(() => {
    let active = true
    const off = window.spectra?.onSpireNetStatus((value) => {
      if (active) setRuntime(value)
    })
    void window.spectra?.spireNetStatus().then((value) => {
      if (active) setRuntime(value)
    })
    return () => {
      active = false
      off?.()
    }
  }, [])

  const busy = runtime?.status === 'installing'
  const supported = PROFILES.some((p) => p.version === runtime?.gameVersion && p.commit === runtime?.gameCommit)
  const installed = runtime?.status === 'ready' &&
    runtime.hostAvailable === true &&
    runtime.hostGameVersion === runtime.gameVersion &&
    runtime.hostGameCommit === runtime.gameCommit
  const models = runtime?.modelLibrary
  const modelsBusy = models?.status === 'downloading'
  const modelsCompatible = runtime?.gameVersion === 'v0.115.0' && runtime.gameCommit === '5b7e59a8'
  const allModelsReady = models?.status === 'ready'

  const install = async (): Promise<void> => {
    const next = await window.spectra?.spireNetInstall()
    if (next) setRuntime(next)
  }
  const chooseGame = async (): Promise<void> => {
    const next = await window.spectra?.spireNetChooseGameDirectory()
    if (next) setRuntime(next)
  }

  const downloadModels = async (): Promise<void> => {
    const next = await window.spectra?.spireNetDownloadModels()
    if (next) setRuntime(next)
  }

  return (
    <Wrap>
      <Hero>
        <Top>
          <div>
            <Eyebrow>LOCAL COMBAT ENGINE</Eyebrow>
            <HeroTitle>SpireNet</HeroTitle>
          </div>
          <Pip $tone={tone(runtime)}>
            {busy ? 'Preparing' : installed ? (runtime?.hostRunningWorkers ? 'Workers running' : 'Ready · idle') : runtime?.status === 'error' ? 'Needs attention' : supported ? 'Setup required' : 'Not detected'}
          </Pip>
        </Top>
        <Intro>
          SpireNet is Reliquary's isolated copy of the Slay the Spire 2 engine. It replays
          the recorded combat history in a separate process, checks that the reconstructed
          combat matches the live game, then searches possible legal plays. It never clicks
          cards or changes your live run.
        </Intro>
        <Links>
          <a href="#" onClick={(event) => { event.preventDefault(); window.spectra?.openExternal('https://github.com/YuuLuo/spirenet') }}>SpireNet source</a>
          <span>·</span>
          <a href="#" onClick={(event) => { event.preventDefault(); window.spectra?.openExternal('https://github.com/YuuLuo/spire-advisor') }}>Engine and model notes</a>
        </Links>
      </Hero>

      <Section>
        <SectionHead>
          <SectionTitle>Installation and connection</SectionTitle>
          <SectionNote>Prepared automatically by Reliquary</SectionNote>
        </SectionHead>
        <Panel>
          <Row>
            <RowMain>
              <RowLabel>Slay the Spire 2 installation</RowLabel>
              <RowDesc>{runtime?.gameDir ?? 'No supported game installation detected yet.'}</RowDesc>
            </RowMain>
            <RowAside><Pip $tone={supported ? 'ok' : 'idle'}>{supported ? 'Detected' : 'Not detected'}</Pip></RowAside>
          </Row>
          <Row>
            <RowMain>
              <RowLabel>Game profile</RowLabel>
              <RowDesc>{runtime?.gameVersion ? runtime.gameVersion + ' · ' + (runtime.gameCommit ?? 'commit unavailable') : 'Waiting for a supported game profile.'}</RowDesc>
            </RowMain>
            <RowAside><Pip $tone={supported ? 'ok' : 'idle'}>{supported ? 'Supported' : 'Unknown'}</Pip></RowAside>
          </Row>
          <Row>
            <RowMain>
              <RowLabel>SpireNet host</RowLabel>
              <RowDesc>
                {installed
                  ? 'Installed for ' + runtime?.hostGameVersion + '/' + runtime?.hostGameCommit + '.'
                  : runtime?.hostAvailable
                    ? 'Installed for another game build. Rebuild required.'
                    : 'The game-specific host has not been installed for this build.'}
              </RowDesc>
            </RowMain>
            <RowAside><Pip $tone={installed ? 'ok' : 'warn'}>{installed ? 'Installed' : 'Not ready'}</Pip></RowAside>
          </Row>
          <Row>
            <RowMain>
              <RowLabel>Worker processes</RowLabel>
              <RowDesc>
                {runtime?.hostRunningWorkers
                  ? runtime.hostRunningWorkers + ' of ' + runtime.hostWorkerCount + ' isolated workers running.'
                  : installed
                    ? 'Installed and waiting. Workers start automatically when a complete combat replay is available.'
                    : 'Workers are unavailable until a matching host is installed.'}
              </RowDesc>
            </RowMain>
            <RowAside><Pip $tone={runtime?.hostRunningWorkers ? 'ok' : 'idle'}>{runtime ? runtime.hostRunningWorkers + '/' + runtime.hostWorkerCount : '—'}</Pip></RowAside>
          </Row>
        </Panel>

        {busy ? (
          <Progress>
            <div className="top">
              <strong>Preparing SpireNet for your game</strong>
              <strong className="percent">{runtime?.progressPercent ?? 0}%</strong>
            </div>
            <div className="step">{runtime?.progress ?? runtime?.detail}</div>
            <div className="bar" role="progressbar" aria-label="SpireNet setup progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={runtime?.progressPercent ?? 0}>
              <span style={{ width: (runtime?.progressPercent ?? 0) + '%' }} />
            </div>
            <p>Progress advances as setup stages complete. Downloads and compilation can hold at the current stage until that task finishes. Keep Reliquary open until verification completes.</p>
          </Progress>
        ) : null}
        {runtime?.error ? <ErrorPanel><strong>SpireNet setup needs attention</strong><Mono className="err">{runtime.error}</Mono></ErrorPanel> : null}
        <Actions>
          <Button $primary disabled={!supported || busy} onClick={() => void install()} aria-busy={busy}>
            {busy ? <Spinner /> : null}{busy ? 'Preparing SpireNet…' : installed ? 'Repair SpireNet' : 'Install SpireNet'}
          </Button>
          <Button disabled={busy} onClick={() => void chooseGame()}>Choose game folder</Button>
        </Actions>
        {!supported && runtime?.status !== 'checking' ? (
          <Hint>Select the folder containing <code>release_info.json</code>. Only the public and public-beta builds listed below can be prepared right now.</Hint>
        ) : null}
      </Section>

      <Section>
        <SectionHead>
          <SectionTitle>Policy model library</SectionTitle>
          <SectionNote>Six Standard-mode character checkpoints · SpireNet {models?.release ?? 'v2.2'}</SectionNote>
        </SectionHead>
        <Card>
          <Row>
            <RowMain>
              <RowLabel>All six character models</RowLabel>
              <RowDesc>
                Download once and keep the verified checkpoints on this PC. Reliquary stores them in
                its user-data folder and can reuse them across game sessions.
              </RowDesc>
            </RowMain>
            <RowAside>
              <Pip $tone={allModelsReady ? 'ok' : modelsBusy ? 'warn' : models?.status === 'error' ? 'bad' : 'idle'}>
                {allModelsReady ? 'All installed' : modelsBusy ? 'Downloading' : models?.status === 'partial' ? 'Partially installed' : models?.status === 'error' ? 'Needs repair' : 'Not installed'}
              </Pip>
            </RowAside>
          </Row>
          <Row>
            <RowMain><RowLabel>Storage</RowLabel><RowDesc>{models?.directory ?? 'User-data model folder'}</RowDesc></RowMain>
            <RowAside><Value>{models ? formatMiB(models.installedBytes) + ' / ' + formatMiB(models.totalBytes) : '496 MiB'}</Value></RowAside>
          </Row>
          {modelsBusy ? (
            <Progress>
              <div className="top">
                <strong>Downloading model checkpoints</strong>
                <strong className="percent">{models?.progressPercent ?? 0}%</strong>
              </div>
              <div className="step">
                {formatMiB(models?.downloadedBytes ?? 0)} of {formatMiB(models?.totalBytes ?? 0)} received and verified
              </div>
              <div className="bar" role="progressbar" aria-label="SpireNet model download progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={models?.progressPercent ?? 0}>
                <span style={{ width: (models?.progressPercent ?? 0) + '%' }} />
              </div>
            </Progress>
          ) : null}
          <Panel>
            {(models?.files ?? []).map((model) => (
              <Row key={model.filename}>
                <RowMain>
                  <RowLabel>{model.character}</RowLabel>
                  <RowDesc>{model.filename} · {formatMiB(model.sizeBytes)}</RowDesc>
                </RowMain>
                <RowAside>
                  <Pip $tone={model.status === 'ready' ? 'ok' : model.status === 'downloading' ? 'warn' : model.status === 'error' ? 'bad' : 'idle'}>
                    {model.status === 'ready' ? 'Verified' : model.status === 'downloading' ? formatMiB(model.downloadedBytes) : model.status === 'error' ? 'Repair' : 'Missing'}
                  </Pip>
                </RowAside>
              </Row>
            ))}
          </Panel>
          {models?.error ? <ErrorPanel><strong>Model download needs attention</strong><Mono className="err">{models.error}</Mono></ErrorPanel> : null}
          <Actions>
            <Button $primary disabled={!modelsCompatible || modelsBusy || allModelsReady || busy} onClick={() => void downloadModels()} aria-busy={modelsBusy}>
              {modelsBusy ? <Spinner /> : null}
              {modelsBusy ? 'Downloading models…' : models?.status === 'partial' || models?.status === 'error' ? 'Download missing models' : 'Download all models'}
            </Button>
          </Actions>
          {!modelsCompatible ? (
            <Hint>
              The published v2.2 checkpoints are validated with Slay the Spire 2 v0.115.0. Model downloads are disabled for other game builds until a matching checkpoint set is available.
            </Hint>
          ) : (
            <Hint>
              These are the six Standard-mode checkpoints. They total about 496 MiB on disk; downloading them does not load all six into memory.
            </Hint>
          )}
        </Card>
      </Section>

      <Section>
        <SectionHead>
          <SectionTitle>Combat verification</SectionTitle>
          <SectionNote>Live replay and state comparison</SectionNote>
        </SectionHead>
        <Panel>
          <Row>
            <RowMain>
              <RowLabel>Latest replay</RowLabel>
              <RowDesc>{advisor?.detail ?? 'Waiting for a complete live combat replay.'}</RowDesc>
            </RowMain>
            <RowAside><Pip $tone={advisor?.status === 'verified' || advisor?.status === 'recommended' || advisor?.status === 'searching' ? 'ok' : advisor?.status === 'rejected' || advisor?.status === 'error' || advisor?.status === 'unavailable' ? 'bad' : 'idle'}>{advisor?.status?.toUpperCase() ?? 'IDLE'}</Pip></RowAside>
          </Row>
          <Row>
            <RowMain><RowLabel>Replay prefix</RowLabel><RowDesc>Recorded actions consumed by the isolated game engine.</RowDesc></RowMain>
            <RowAside><Value>{advisor?.replayEvents ?? 0}</Value></RowAside>
          </Row>
          <Row>
            <RowMain><RowLabel>Live-state fields matched</RowLabel><RowDesc>A recommendation is withheld unless the reconstructed state matches the live snapshot.</RowDesc></RowMain>
            <RowAside><Value>{advisor?.comparedFields ?? 0}</Value></RowAside>
          </Row>
          <Row>
            <RowMain><RowLabel>Replay game profile</RowLabel><RowDesc>{advisor?.gameVersion ? advisor.gameVersion + ' · ' + (advisor.gameCommit ?? 'commit unavailable') : 'No replay profile yet.'}</RowDesc></RowMain>
            <RowAside><Pip $tone={advisor?.gameVersion ? 'ok' : 'idle'}>{advisor?.gameVersion ? 'Captured' : 'Pending'}</Pip></RowAside>
          </Row>
          <Row>
            <RowMain><RowLabel>Live-state comparison</RowLabel><RowDesc>{advisor?.liveStateMatch === true ? 'Reconstructed combat matches the live snapshot.' : advisor?.liveStateMatch === false ? 'The reconstructed combat did not pass live-state verification.' : 'Waiting for replay verification.'}</RowDesc></RowMain>
            <RowAside><Pip $tone={advisor?.liveStateMatch === true ? 'ok' : advisor?.liveStateMatch === false ? 'bad' : 'idle'}>{advisor?.liveStateMatch === true ? 'Matched' : advisor?.liveStateMatch === false ? 'Mismatch' : 'Pending'}</Pip></RowAside>
          </Row>
        </Panel>
      </Section>

      <Section>
        <SectionHead><SectionTitle>Supported game builds</SectionTitle><SectionNote>Exact game assembly fingerprints are checked</SectionNote></SectionHead>
        <Panel>
          {PROFILES.map((profile) => {
            const active = profile.version === runtime?.gameVersion && profile.commit === runtime?.gameCommit
            const host = profile.version === runtime?.hostGameVersion && profile.commit === runtime?.hostGameCommit
            return (
              <Row key={profile.version}>
                <RowMain><RowLabel>{profile.version} · {profile.label}</RowLabel><RowDesc>Game commit {profile.commit}</RowDesc></RowMain>
                <RowAside>{active ? <Pip $tone="ok">Your game</Pip> : null}{host ? <Pip $tone="ok">Host built</Pip> : null}</RowAside>
              </Row>
            )
          })}
        </Panel>
      </Section>

      <Section>
        <SectionHead><SectionTitle>What setup does</SectionTitle></SectionHead>
        <Card>
          <CardTitle>All managed inside Reliquary</CardTitle>
          <Steps>
            <li>Detects your installed game and verifies its exact version and assembly fingerprint.</li>
            <li>Downloads the .NET build SDK and a small isolated Python helper if your PC does not already have suitable tools.</li>
            <li>Builds SpireNet for your game, extracts its English localization tables, then runs boot and engine self-checks.</li>
            <li>Stores the prepared host and required local game references in Reliquary's user-data folder.</li>
            <li>Starts isolated workers automatically when a complete combat replay is ready.</li>
          </Steps>
          <Note>The game's managed assemblies and localization are used locally to compile the host. They are not bundled in the Reliquary installer, uploaded, or redistributed.</Note>
        </Card>
      </Section>
    </Wrap>
  )
}

const Wrap = styled.div`
  width: min(820px, 100%);
  margin: 0 auto;
  padding: 28px 24px 60px;
  @media (max-width: 560px) { padding: 20px 14px 42px; }
`

const Hero = styled.section`
  padding: 25px 27px 23px;
  margin-bottom: 30px;
  border: 1px solid oklch(0.82 0.1 300 / 22%);
  border-radius: 14px;
  background:
    radial-gradient(90% 140% at 100% 0%, oklch(0.54 0.14 300 / 15%), transparent 62%),
    linear-gradient(140deg, rgba(42, 37, 49, 0.84), rgba(31, 28, 27, 0.8));
  box-shadow: 6px 6px 0 oklch(0 0 0 / 22%);
`
const Top = styled.div`
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
`
const Eyebrow = styled.div`
  color: var(--brand);
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 1.4px;
`
const HeroTitle = styled.h1`
  margin: 3px 0 0;
  color: var(--sts-color-cream);
  font-family: var(--font-display);
  font-size: 31px;
  letter-spacing: 0.4px;
  text-shadow: 2px 2px 0 oklch(0 0 0 / 36%);
`
const Intro = styled.p`
  max-width: 670px;
  margin: 13px 0 0;
  color: var(--ink-dim);
  font-size: var(--fs-base);
  line-height: 1.65;
`
const Links = styled.div`
  display: flex;
  align-items: center;
  gap: 9px;
  margin-top: 15px;
  color: var(--ink-faint);
  font-size: var(--fs-sm);
  a { color: var(--brand); text-decoration: underline; text-underline-offset: 3px; }
`
const Panel = styled.div`
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: rgba(38, 35, 33, 0.55);
`
const Actions = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 9px;
  margin-top: 13px;
`
const Progress = styled(Card)`
  margin-top: 13px;
  padding: 15px 17px;
  .top { display: flex; align-items: center; justify-content: space-between; gap: 14px; color: var(--ink); }
  .percent { color: var(--brand); font-variant-numeric: tabular-nums; }
  .step { margin-top: 8px; color: var(--brand); font-size: var(--fs-sm); }
  .bar { height: 6px; margin-top: 10px; overflow: hidden; border-radius: 8px; background: oklch(1 0 0 / 9%); }
  .bar span { display: block; height: 100%; border-radius: inherit; background: var(--brand); transition: width 240ms ease; }
  p { margin: 9px 0 0; color: var(--ink-faint); font-size: var(--fs-xs); line-height: 1.5; }
`
const ErrorPanel = styled.div`
  display: grid;
  gap: 7px;
  margin-top: 12px;
  padding: 13px 15px;
  border: 1px solid oklch(0.65 0.18 25 / 35%);
  border-radius: 9px;
  background: oklch(0.38 0.1 25 / 12%);
  color: var(--sts-color-cream);
  font-size: var(--fs-sm);
`
const Hint = styled.p`
  margin: 10px 2px 0;
  color: var(--ink-faint);
  font-size: var(--fs-xs);
  line-height: 1.5;
`
const Value = styled.strong`
  min-width: 32px;
  text-align: right;
  font-family: var(--font-mono);
  font-size: var(--fs-md);
  color: var(--ink);
  font-variant-numeric: tabular-nums;
`
const Steps = styled.ol`
  display: grid;
  gap: 10px;
  margin: 0;
  padding-left: 21px;
  color: var(--ink-dim);
  font-size: var(--fs-sm);
  line-height: 1.55;
  li::marker { color: var(--brand); font-weight: 700; }
`
const Note = styled.p`
  margin: 15px 0 0;
  padding-top: 12px;
  border-top: 1px solid var(--line);
  color: var(--ink-faint);
  font-size: var(--fs-xs);
  line-height: 1.55;
`
