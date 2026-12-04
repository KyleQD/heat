#!/usr/bin/env node
/** Execute the shipped server and worker from an isolated packaged filesystem.
 * This is a destructive fixture smoke: use only the disposable database created
 * by smoke-api-image.sh, or a dedicated local test database with the same roles.
 */
import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

assert.equal(process.env.HEAT_PACKAGING_SMOKE, "1", "Set HEAT_PACKAGING_SMOKE=1 only for a disposable fixture database.");
const root = resolve(process.argv[2] ?? process.cwd());
const port = Number(process.env.HEAT_SMOKE_PORT ?? "18787");
assert(Number.isInteger(port) && port > 1024 && port < 65536, "Invalid fixture port.");
const apiURL = new URL(process.env.HEAT_SMOKE_API_DATABASE_URL ?? "");
const workerURL = new URL(process.env.HEAT_SMOKE_WORKER_DATABASE_URL ?? "");
assert.notEqual(apiURL.username, workerURL.username, "API and worker must use separate restricted fixture logins.");
assert.equal(apiURL.host + apiURL.pathname, workerURL.host + workerURL.pathname, "Smoke roles must use the same disposable database.");
const mode = process.env.HEAT_SMOKE_NODE_ENV ?? "production";
assert(["test", "production"].includes(mode));
const baseEnv = {
  PATH: process.env.PATH ?? "", NODE_ENV: mode, PORT: String(port),
  LOG_LEVEL: "warn", GIT_SHA: process.env.GIT_SHA ?? "packaging-smoke",
  HEAT_INTELLIGENCE_ENABLED: "false",
  ...(mode === "test" ? { API_HOST: "127.0.0.1" } : {}),
};
// Provider, identity, connector and cache credentials are deliberately not inherited.
for (const path of ["tsconfig.base.json", "apps/api/src/server.ts", "apps/api/src/worker.ts", "apps/api/src/db/preflightCli.ts", "apps/api/migrations/0027_worker_runtime_permissions.sql",
  ...["domain", "api-contracts", "config", "intelligence"].flatMap(name => [`packages/${name}/package.json`, `packages/${name}/src/index.ts`, `packages/${name}/tsconfig.json`])]) {
  await access(resolve(root, path));
}
const { Pool } = createRequire(resolve(root, "package.json"))("pg");
for (const [url, expectedRole, forbiddenRole] of [[apiURL, "heat_api", "heat_worker"], [workerURL, "heat_worker", "heat_api"]]) {
  const db = new Pool({ connectionString: url.toString(), connectionTimeoutMillis: 5000 });
  try {
    const { rows } = await db.query("SELECT rolsuper, rolbypassrls, pg_has_role(current_user, $1, 'member') AS allowed, pg_has_role(current_user, $2, 'member') AS forbidden FROM pg_roles WHERE rolname=current_user", [expectedRole, forbiddenRole]);
    assert.equal(rows[0]?.rolsuper, false); assert.equal(rows[0]?.rolbypassrls, false);
    assert.equal(rows[0]?.allowed, true, `Fixture login must inherit ${expectedRole}.`);
    assert.equal(rows[0]?.forbidden, false, "Fixture login must not mix API and worker permissions.");
  } finally { await db.end(); }
}

function start(args, databaseURL) {
  const child = spawn(process.execPath, ["--import", "tsx", ...args], {
    cwd: root, env: { ...baseEnv, DATABASE_URL: databaseURL }, stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", data => { output = (output + data.toString()).slice(-64_000); });
  const done = new Promise((resolveDone, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolveDone({ code, signal }));
  });
  return { child, done, output: () => output };
}
async function stop(proc) {
  if (proc.child.exitCode !== null || proc.child.signalCode !== null) return;
  proc.child.kill("SIGTERM");
  const outcome = await Promise.race([proc.done, delay(5000, undefined, { ref: false }).then(() => null)]);
  if (!outcome) { proc.child.kill("SIGKILL"); await proc.done; throw new Error("Packaged process did not stop within five seconds."); }
}
async function json(path) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(3000) });
  assert.equal(response.status, 200, `Packaged API ${path} returned ${response.status}.`);
  return response.json();
}

for (const [role, url] of [["api", apiURL], ["worker", workerURL]]) {
  const preflight = start(["apps/api/src/db/preflightCli.ts", `--role=${role}`, "--require-current"], url.toString());
  try {
    const outcome = await Promise.race([preflight.done, delay(30_000, undefined, { ref: false }).then(() => null)]);
    assert(outcome?.code === 0, `Packaged ${role} preflight failed.\n${preflight.output()}`);
  } finally { await stop(preflight); }
}

const api = start(["apps/api/src/server.ts"], apiURL.toString());
let worker;
try {
  let ready = false;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    assert(api.child.exitCode === null && api.child.signalCode === null, `Packaged API exited before readiness.\n${api.output()}`);
    try { const body = await json("/v1/ready"); ready = body.status === "ready" && body.database === "ok"; } catch { /* bounded startup wait */ }
    if (ready) break;
    await delay(500);
  }
  assert(ready, `Packaged API did not become ready.\n${api.output()}`);
  const health = await json("/v1/health");
  assert.equal(health.status, "ok"); assert.equal(health.version, baseEnv.GIT_SHA);
  const layers = await json("/v1/intelligence/layers");
  assert.equal(layers.layers.length, 6, "The intelligence workspace must load in the runtime image.");
  const events = await json("/v1/intelligence/map?layer=events&period=7d");
  assert.equal(events.mode, "live"); assert.equal(events.layer, "events"); assert(Array.isArray(events.points));
  console.log("PASS packaged API: health, readiness, six intelligence layers and real public map response under heat_api.");

  const startedAt = new Date().toISOString();
  worker = start(["apps/api/src/worker.ts", "--once", "heat_model_refresh"], workerURL.toString());
  const outcome = await Promise.race([worker.done, delay(60_000, undefined, { ref: false }).then(() => null)]);
  assert(outcome?.code === 0, `Packaged one-shot worker failed or exceeded sixty seconds.\n${worker.output()}`);
  const db = new Pool({ connectionString: workerURL.toString(), connectionTimeoutMillis: 5000 });
  try {
    const result = await db.query("SELECT status, finished_at FROM job_runs WHERE job_name='heat_model_refresh' AND started_at >= $1 ORDER BY started_at DESC LIMIT 1", [startedAt]);
    assert.equal(result.rows[0]?.status, "success", "Worker must record a real successful run.");
    assert(result.rows[0]?.finished_at, "Worker run must have a completion timestamp.");
  } finally { await db.end(); }
  console.log("PASS packaged worker: one-shot heat_model_refresh completed and recorded success under heat_worker.");
} finally {
  const stopped = await Promise.allSettled([...(worker ? [stop(worker)] : []), stop(api)]);
  const failed = stopped.find(result => result.status === "rejected");
  if (failed) throw failed.reason;
}
console.log("PASS packaged process shutdown.");
