/**
 * Self-check for the independent combat model and Scry snapshot adapter.
 *
 * The repository uses standalone Node self-checks rather than a test runner.
 * esbuild is already installed transitively with Vite, so this adds no test
 * dependency or separate test configuration.
 *
 *   npm run combat:selfcheck
 */

import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = dirname(here);
const outDir = await mkdtemp(join(tmpdir(), "combat-selfcheck-"));
const entry = join(outDir, "entry.ts");
const outFile = join(outDir, "combat-selfcheck.mjs");

try {
  let build;
  try {
    ({ build } = await import("esbuild"));
  } catch {
    console.error("esbuild not found. Run npm install first; Vite supplies this dependency.");
    process.exitCode = 2;
    process.exit();
  }

  const modelTest = join(
    repo,
    "src/renderer/src/overlays/sts2/combat/__tests__/model.test.ts"
  ).replace(/\\/g, "/");
  const adapterTest = join(
    repo,
    "src/renderer/src/overlays/sts2/combat/__tests__/stateAdapter.test.ts"
  ).replace(/\\/g, "/");

  const actionTest = join(
    repo,
    "src/renderer/src/overlays/sts2/combat/__tests__/actions.test.ts"
  ).replace(/\\/g, "/");
  const simulationTest = join(
    repo,
    "src/renderer/src/overlays/sts2/combat/__tests__/simulation.test.ts"
  ).replace(/\\/g, "/");
  const simulatorTest = join(
    repo,
    "src/renderer/src/overlays/sts2/combat/__tests__/simulator.test.ts"
  ).replace(/\\/g, "/");
  const eventTest = join(
    repo,
    "src/renderer/src/overlays/sts2/combat/__tests__/events.test.ts"
  ).replace(/\\/g, "/");

  const headlessStateTest = join(
    repo,
    "src/main/headless/__tests__/LiveCombatState.test.ts"
  ).replace(/\\/g, "/");

  const headlessPlannerTest = join(
    repo,
    "src/main/headless/__tests__/CombatSearchPlanner.test.ts"
  ).replace(/\\/g, "/");

  const recommendationGateTest = join(
    repo,
    "src/main/headless/__tests__/RecommendationRefreshGate.test.ts"
  ).replace(/\\/g, "/");

  const classStateProofTest = join(repo, "src/main/headless/__tests__/ClassStateProof.test.ts").replace(/\\/g, "/");
  const advisorPublicationTest = join(
    repo,
    "src/main/headless/__tests__/AdvisorPublication.test.ts"
  ).replace(/\\/g, "/");

  const revisionKeyTest = join(repo, "src/main/headless/__tests__/HeadlessRevisionKey.test.ts").replace(/\\/g, "/");

  await writeFile(
    entry,
    [
      'export { runModelTests } from ' + JSON.stringify(modelTest),
      'export { runStateAdapterTests } from ' + JSON.stringify(adapterTest),
      'export { runActionTests } from ' + JSON.stringify(actionTest),
      'export { runSimulationTests } from ' + JSON.stringify(simulationTest),
      'export { runEventTests } from ' + JSON.stringify(eventTest),
      'export { runSimulatorTests } from ' + JSON.stringify(simulatorTest),
      'export { runHeadlessStateTests } from ' + JSON.stringify(headlessStateTest),
      'export { runHeadlessPlannerTests } from ' + JSON.stringify(headlessPlannerTest),
      'export { runRecommendationRefreshGateTests } from ' + JSON.stringify(recommendationGateTest),
      'export { runClassStateProofTests } from ' + JSON.stringify(classStateProofTest),
      'export { runAdvisorPublicationTests } from ' + JSON.stringify(advisorPublicationTest),
      'export { runHeadlessRevisionKeyTests, profileHeadlessRevisionKeys } from ' + JSON.stringify(revisionKeyTest),
      ""
    ].join("\n"),
    "utf8"
  );

  await build({
    entryPoints: [entry],
    outfile: outFile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    alias: { "@shared/types": join(repo, "src/shared/types.ts") },
    logLevel: "warning"
  });

  const tests = await import(pathToFileURL(outFile).href);
  const cases = [
    ["combat model and cloning", tests.runModelTests],
    ["combat snapshot adapter and visibility", tests.runStateAdapterTests],
    ["combat legal action generation", tests.runActionTests],
    ["combat operations and partial piles", tests.runSimulationTests],
    ["combat event ordering and event budget", tests.runEventTests],
    ["combat action execution and enemy uncertainty", tests.runSimulatorTests],
    ["SpireNet live-state completeness and ordering", tests.runHeadlessStateTests],
    ["SpireNet planner root-action isolation", tests.runHeadlessPlannerTests],
    ["SpireNet recommendation refresh gate", tests.runRecommendationRefreshGateTests],
    ["SpireNet root class state proof", tests.runClassStateProofTests],
    ["SpireNet semantic advisor publication gate", tests.runAdvisorPublicationTests],
    ["SpireNet replay revision identity and digest cache", tests.runHeadlessRevisionKeyTests]
  ];

  let passed = 0;
  for (const [label, run] of cases) {
    await run();
    passed++;
    console.log("  ok   " + label);
  }
  console.log("\n" + String(passed) + " combat self-check groups passed.");
  if (process.argv.includes("--profile-revision")) tests.profileHeadlessRevisionKeys();
} catch (error) {
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
} finally {
  await rm(outDir, { recursive: true, force: true });
}
