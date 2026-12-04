#!/usr/bin/env node
/** Docker-unavailable diagnostic: reproduce the Dockerfile's dependency and
 * runtime COPY sets in a new directory. It does not claim container, Node22,
 * filesystem-permission, or Docker networking verification; CI runs those.
 * Usage: node scripts/stage-api-package.mjs NEW_DIRECTORY [--offline]
 */
import { cp, mkdir, readFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";

assert(process.argv[2], "Choose a new output directory.");
assert(process.argv.length <= 4 && (!process.argv[3] || process.argv[3] === "--offline"), "Only --offline is supported.");
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = resolve(process.argv[2]);
await mkdir(output); // Refuse existing directories; never overwrite a checkout.
const deps = resolve(output, "deps"), runtime = resolve(output, "runtime");
await mkdir(deps); await mkdir(runtime);
const dockerfile = await readFile(resolve(repo, "apps/api/Dockerfile"), "utf8");
let stage = "", install = "";
const copies = [];
for (const line of dockerfile.split("\n")) {
  const from = /^FROM .* AS (\w+)$/i.exec(line.trim());
  if (from) { stage = from[1]; continue; }
  if (stage === "deps" && /^RUN /.test(line)) install = line.slice(4).trim();
  if (!["deps", "runtime"].includes(stage) || !/^COPY /.test(line)) continue;
  assert(!line.includes("\\") && !line.includes("["), "Update staging diagnostic for the new Docker COPY syntax.");
  const args = line.trim().split(/\s+/).slice(1);
  const dependencyCopy = args[0] === "--from=deps";
  if (dependencyCopy) args.shift();
  assert(!args.some(arg => arg.startsWith("--")), "Unsupported Docker COPY option.");
  const destination = args.pop(); assert(destination);
  for (const source of args) copies.push({ stage, source, destination, dependencyCopy, multiple: args.length > 1 });
}
assert.equal(install, "npm ci --workspace @heat/api --include-workspace-root=false --include=dev", "Keep this diagnostic aligned with the locked Docker dependency installation.");
async function copy(entry) {
  const base = entry.dependencyCopy ? deps : repo;
  const source = resolve(base, entry.source.replace(/^\/app\//, ""));
  const target = resolve(entry.stage === "deps" ? deps : runtime, entry.destination,
    entry.destination.endsWith("/") || entry.multiple ? basename(source) : "");
  await mkdir(dirname(target), { recursive: true });
  await cp(source, target, { recursive: true, verbatimSymlinks: true });
}
for (const entry of copies.filter(entry => entry.stage === "deps")) await copy(entry);
const installed = spawnSync("npm", ["ci", "--workspace", "@heat/api", "--include-workspace-root=false", "--include=dev", ...(process.argv[3] ? ["--offline"] : [])], { cwd: deps, stdio: "inherit" });
assert.equal(installed.status, 0, "The exact locked workspace install failed; no broad-install fallback is permitted.");
for (const entry of copies.filter(entry => entry.stage === "runtime")) await copy(entry);
const checked = spawnSync(process.execPath, ["node_modules/typescript/bin/tsc", "--noEmit", "-p", "apps/api"], { cwd: runtime, stdio: "inherit" });
assert.equal(checked.status, 0, "The staged runtime typecheck failed.");
console.log(`Staged Docker runtime COPY set at ${runtime} using ${process.version}. Run check-api-package.mjs against this directory with dedicated fixture roles.`);
