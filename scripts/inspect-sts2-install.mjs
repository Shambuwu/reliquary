#!/usr/bin/env node
/**
 * Identify the exact installed Slay the Spire 2 assembly before selecting a headless host.
 *
 * Usage:
 *   node scripts/inspect-sts2-install.mjs --game-dir "<game install directory>"
 *   node scripts/inspect-sts2-install.mjs --selfcheck
 *
 * The assembly fingerprint is authoritative. release_info.json is cross-checked, not trusted as a substitute.
 * An unknown hash is reported as unverified, even when the version string looks familiar.
 */
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

export const KNOWN_BUILDS = Object.freeze([
  {
    id: 'sts2-v0.113.1',
    version: 'v0.113.1',
    commit: 'd09d48e5',
    sha256: '62ecbe91093e1fa862de4329aac865209dcb297804caf0f0520d92d8c0b4a9c3',
    reference: 'YuuLuo/spirenet@v1.1',
    referenceUrl: 'https://github.com/YuuLuo/spirenet/tree/v1.1/host'
  },
  {
    id: 'sts2-v0.114.0',
    version: 'v0.114.0',
    commit: 'a7b9a9c0',
    sha256: 'ddceb87905b6096deb7be975922e24a53992453675df26df545b1c46b1826c5d',
    reference: 'YuuLuo/spirenet@main (pinned v0.114.0 profile)',
    referenceUrl: 'https://github.com/YuuLuo/spirenet/tree/main/host'
  }
]);

export function classifyBuild(sha256, releaseInfo) {
  const match = KNOWN_BUILDS.find((build) => build.sha256 === sha256) ?? null;
  if (!match) {
    return {
      status: 'unverified',
      matchedBuild: null,
      releaseInfoMatches: false,
      reference: null,
      reason: 'The sts2.dll fingerprint does not match a verified SpireNet host profile. Release metadata alone is not sufficient to establish compatibility.'
    };
  }

  const releaseInfoMatches = releaseInfo?.version === match.version && releaseInfo?.commit === match.commit;
  return {
    status: releaseInfoMatches ? 'exact-known-build' : 'known-fingerprint-metadata-mismatch',
    matchedBuild: { id: match.id, version: match.version, commit: match.commit, sha256: match.sha256 },
    releaseInfoMatches,
    reference: { project: match.reference, url: match.referenceUrl },
    reason: releaseInfoMatches
      ? 'The assembly hash and release_info.json agree with a known SpireNet host profile. This is a compatibility starting point, not proof that Reliquary integration is complete.'
      : 'The assembly hash matches a known profile, but release_info.json disagrees or is incomplete. Do not build until the discrepancy is explained.'
  };
}

async function findGameAssembly(gameDir) {
  const direct = join(gameDir, 'sts2.dll');
  try {
    if ((await stat(direct)).isFile()) return direct;
  } catch { /* use the standard platform data directory below */ }

  const entries = await readdir(gameDir, { withFileTypes: true });
  const dataDirs = entries.filter((entry) => entry.isDirectory() && /^data_sts2_/.test(entry.name));
  const matches = [];
  for (const dir of dataDirs) {
    const candidate = join(gameDir, dir.name, 'sts2.dll');
    try {
      if ((await stat(candidate)).isFile()) matches.push(candidate);
    } catch { /* one platform folder may not contain the assembly */ }
  }
  if (matches.length !== 1) {
    throw new Error(\`Expected exactly one sts2.dll in \${gameDir} or its data_sts2_* folders, found \${matches.length}.\`);
  }
  return matches[0];
}

export async function inspectInstall(gameDir) {
  const root = resolve(gameDir);
  const assemblyPath = await findGameAssembly(root);
  const releaseInfoPath = join(root, 'release_info.json');
  const pckPath = join(root, 'SlayTheSpire2.pck');

  const [assembly, releaseText, pckStat] = await Promise.all([
    readFile(assemblyPath),
    readFile(releaseInfoPath, 'utf8'),
    stat(pckPath).catch(() => null)
  ]);
  let releaseInfo;
  try {
    releaseInfo = JSON.parse(releaseText);
  } catch (error) {
    throw new Error(\`Could not parse \${releaseInfoPath}: \${error instanceof Error ? error.message : String(error)}\`);
  }
  const sha256 = createHash('sha256').update(assembly).digest('hex');
  const classification = classifyBuild(sha256, releaseInfo);

  return {
    gameDirectory: root,
    assemblyPath,
    assemblyBytes: assembly.byteLength,
    assemblySha256: sha256,
    releaseInfoPath,
    releaseInfo: {
      version: typeof releaseInfo?.version === 'string' ? releaseInfo.version : null,
      commit: typeof releaseInfo?.commit === 'string' ? releaseInfo.commit : null
    },
    gamePackPresent: pckStat?.isFile() === true,
    classification
  };
}

export async function runSelfcheck() {
  for (const build of KNOWN_BUILDS) {
    const result = classifyBuild(build.sha256, { version: build.version, commit: build.commit });
    assert.equal(result.status, 'exact-known-build', \`\${build.id} should match exactly\`);
    assert.equal(result.matchedBuild.id, build.id);
  }

  const v113 = KNOWN_BUILDS[0];
  assert.equal(classifyBuild(v113.sha256, { version: 'v0.113.0', commit: v113.commit }).status,
    'known-fingerprint-metadata-mismatch');
  assert.equal(classifyBuild(v113.sha256, { version: v113.version, commit: 'wrong' }).releaseInfoMatches, false);
  assert.equal(classifyBuild('0'.repeat(64), { version: v113.version, commit: v113.commit }).status, 'unverified');

  const root = await mkdtemp(join(tmpdir(), 'reliquary-sts2-inspect-'));
  try {
    const dataDir = join(root, 'data_sts2_windows_x86_64');
    await mkdir(dataDir);
    await writeFile(join(dataDir, 'sts2.dll'), Buffer.from('synthetic-sts2-dll'));
    await writeFile(join(root, 'release_info.json'), JSON.stringify({ version: v113.version, commit: v113.commit }));
    await writeFile(join(root, 'SlayTheSpire2.pck'), Buffer.from('synthetic-game-pack'));
    const inspected = await inspectInstall(root);
    assert.equal(inspected.releaseInfo.version, v113.version);
    assert.equal(inspected.releaseInfo.commit, v113.commit);
    assert.equal(inspected.gamePackPresent, true);
    assert.equal(inspected.classification.status, 'unverified', 'metadata must not override an unknown assembly hash');
    assert.equal(inspected.assemblyPath, join(dataDir, 'sts2.dll'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
  return { ok: true, cases: 10 };
}

function usage() {
  return 'Usage: node scripts/inspect-sts2-install.mjs --game-dir "<Slay the Spire 2 install directory>"\n' +
    '       node scripts/inspect-sts2-install.mjs --selfcheck\n' +
    'The game directory must contain release_info.json and SlayTheSpire2.pck, plus sts2.dll either directly or in data_sts2_*.';
}

async function main(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(usage() + '\n');
    return 0;
  }
  if (argv.includes('--selfcheck')) {
    process.stdout.write(JSON.stringify(await runSelfcheck(), null, 2) + '\n');
    return 0;
  }
  let gameDir = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--game-dir') {
      gameDir = argv[++i] ?? null;
      if (!gameDir) throw new Error('--game-dir requires a path.');
    } else {
      throw new Error(\`Unknown argument: \${argv[i]}\`);
    }
  }
  gameDir ??= process.env.STS2_GAME_DIR ?? process.env.SPIREHOST_GAME_DIR ?? null;
  if (!gameDir) throw new Error('Provide --game-dir or set STS2_GAME_DIR.\n' + usage());

  const result = await inspectInstall(gameDir);
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  return result.classification.status === 'exact-known-build' ? 0 : 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((error) => {
    process.stderr.write(\`inspect-sts2-install: \${error instanceof Error ? error.message : String(error)}\n\`);
    process.exitCode = 1;
  });
}
