import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHostPackage, parsePackageArgs } from "./host-package.mjs";
import { parsePlanArgs } from "./host-install-plan.mjs";
import { buildHostWeb } from "./host-build.mjs";
import { createInstallationPlan, fileHash, json, packageDigest, relativePath, scopedWebManifest, validatePackage, verifyHostAssets, walkFiles, writePlanOutsideHost } from "./host-lib.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
async function sandbox(t) {
  const root = await mkdtemp(path.join(tmpdir(), "heat-host-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
async function put(root, relative, contents) {
  await mkdir(path.dirname(path.join(root, relative)), { recursive: true });
  await writeFile(path.join(root, relative), contents);
}
async function fixture(t, entries = { "app/heat/route.ts": "export const GET = () => new Response(null);\n" }) {
  const root = await sandbox(t), bundle = path.join(root, "package"), host = path.join(root, "host");
  await mkdir(bundle); await mkdir(host);
  const files = [];
  for (const [destination, content] of Object.entries(entries)) {
    const relative = `overlay/${destination}`;
    await put(bundle, relative, content);
    const { gitBlob: unused, ...hash } = await fileHash(bundle, relative);
    files.push({ ...hash, destination });
  }
  const manifest = { schemaVersion: 1, kind: "heat-next-host-package", source: { revision: "a".repeat(40) }, integration: { sourceProjection: "Not configured" }, files };
  manifest.packageId = packageDigest(manifest);
  await put(bundle, "heat-host-manifest.json", json(manifest));
  return { root, bundle, host, manifest };
}
async function assetFixture(t) {
  const root = await sandbox(t);
  await put(root, "index.html", '<link rel="icon" href="/heat/icon.svg"><link rel="manifest" href="/heat/manifest.webmanifest"><script type="module" src="/heat/assets/main.js"></script>');
  await put(root, "icon.svg", "<svg/>");
  await put(root, "assets/main.js", 'import { value } from "./shared.js"; import("./lazy.js"); console.log(value);');
  await put(root, "assets/shared.js", "export const value = 1;");
  await put(root, "assets/lazy.js", 'export const lazy = "ready";');
  await put(root, "assets/main.css", '.icon{background:url("../icon.svg")}');
  await put(root, "manifest.webmanifest", json(scopedWebManifest({ name: "HEAT", start_url: "/", scope: "/", icons: [{ src: "/icon.svg" }] })));
  await put(root, ".vite/manifest.json", json({
    "src/main.tsx": { file: "assets/main.js", isEntry: true, css: ["assets/main.css"], imports: ["shared"], dynamicImports: ["lazy"] },
    shared: { file: "assets/shared.js" }, lazy: { file: "assets/lazy.js" },
  }));
  return root;
}

test("package and planner commands require explicit destinations and reject apply/unknown flags", () => {
  assert.throws(() => parsePackageArgs([]), /explicit/u);
  assert.deepEqual(parsePackageArgs(["--output", "/tmp/package"]), { output: "/tmp/package", signInPath: "/flow/login" });
  assert.equal(parsePackageArgs(["--output", "/tmp/package", "--sign-in-path", "/login"]).signInPath, "/login");
  assert.throws(() => parsePackageArgs(["--output", "a", "--output", "b"]), /Duplicate/u);
  assert.throws(() => parsePackageArgs(["--output", "a", "--sign-in-path", "/flow/login", "--sign-in-path", "/flow/login"]), /Duplicate/u);
  assert.throws(() => parsePackageArgs(["--output", "a", "--sign-in-path", "https://foreign.example/login"]), /same-origin/u);
  assert.throws(() => parsePackageArgs(["--output", "a", "--sign-in-path", "/login?next=elsewhere"]), /same-origin/u);
  assert.throws(() => parsePlanArgs(["--package", "a", "--target", "b"]), /Explicit/u);
  assert.throws(() => parsePlanArgs(["--package", "a", "--target", "b", "--output", "c", "--apply", "yes"]), /Usage/u);
});

test("the /heat entry preserves a shared view and always redirects within the host", async () => {
  const { transpileModule, ScriptTarget, ModuleKind } = await import("typescript");
  const source = await readFile(path.join(ROOT, "integrations/flow/packaging/heat-entry.ts"), "utf8");
  const compiled = transpileModule(source, { compilerOptions: { target: ScriptTarget.ES2022, module: ModuleKind.ESNext } });
  const entry = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputText).toString("base64")}`);
  const response = entry.GET(new Request("https://current-flow.example/heat/?layer=events&period=7d&theme=flow"));
  assert.equal(response.status, 307);
  assert.equal(response.headers.get("location"), "/heat/index.html?layer=events&period=7d&theme=flow");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(entry.HEAD(new Request("https://current-flow.example/heat")).headers.get("location"), "/heat/index.html");
});

test("packaging refuses existing outputs and checkout destinations before building", async t => {
  const root = await sandbox(t);
  await put(root, "keep.txt", "host-owned data");
  await assert.rejects(createHostPackage({ output: root }), /EEXIST/u);
  assert.equal(await readFile(path.join(root, "keep.txt"), "utf8"), "host-owned data");
  await assert.rejects(createHostPackage({ output: path.join(ROOT, "host-output-must-not-exist") }), /outside/u);
});

test("the internal web builder refuses an existing output before typechecking or writing assets", async t => {
  const root = await sandbox(t), existing = path.join(root, "existing");
  await mkdir(existing); await put(existing, "keep.txt", "unchanged");
  await assert.rejects(buildHostWeb(ROOT, existing, path.join(root, "env")), /EEXIST/u);
  assert.equal(await readFile(path.join(existing, "keep.txt"), "utf8"), "unchanged");
});

test("read-only planning distinguishes additions, identical files and conflicts", async t => {
  const { bundle, host } = await fixture(t, { "app/heat/route.ts": "new route", "public/heat/index.html": "same", "integrations/flow/identity.server.ts": "new identity" });
  await put(host, "public/heat/index.html", "same");
  await put(host, "integrations/flow/identity.server.ts", "newer local implementation");
  await put(host, "package.json", '{"name":"current-flow"}');
  const before = await Promise.all((await walkFiles(host)).map(file => fileHash(host, file)));
  const plan = await createInstallationPlan(bundle, host);
  assert.deepEqual(plan.counts, { add: 1, identical: 1, conflict: 1 });
  assert.equal(plan.hostFilesWritten, 0); assert.equal(plan.dryRun, true);
  assert.equal(plan.requiresSourceReview, true);
  assert.deepEqual(await Promise.all((await walkFiles(host)).map(file => fileHash(host, file))), before);
});

test("target symlinks and file parents are reported without following or overwriting them", async t => {
  const { root, bundle, host } = await fixture(t, { "public/heat/index.html": "new", "integrations/flow/identity.server.ts": "new" });
  const outside = path.join(root, "outside"); await mkdir(outside); await put(outside, "index.html", "keep outside");
  await mkdir(path.join(host, "public")); await symlink(outside, path.join(host, "public/heat"));
  await put(host, "integrations", "not a directory");
  const plan = await createInstallationPlan(bundle, host);
  assert.equal(plan.counts.conflict, 2);
  assert.match(plan.entries.find(entry => entry.path === "public/heat/index.html").reason, /symlink/u);
  assert.equal(await readFile(path.join(outside, "index.html"), "utf8"), "keep outside");
  assert.equal(await readFile(path.join(host, "integrations"), "utf8"), "not a directory");
});

test("a root page conflicts with the /heat route even when proposed files are absent", async t => {
  const { bundle, host } = await fixture(t);
  await put(host, "app/heat/page.tsx", "export default function ExistingHeat() {};");
  const plan = await createInstallationPlan(bundle, host);
  assert.equal(plan.counts.add, 1); assert.equal(plan.hasConflicts, true);
  assert.equal(plan.routeConflicts[0].path, "app/heat/page.tsx");
});

test("plan output cannot mutate a checkout, a package or an existing reviewed plan", async t => {
  const { root, bundle, host } = await fixture(t);
  const plan = await createInstallationPlan(bundle, host);
  await assert.rejects(writePlanOutsideHost(plan, path.join(host, "new/plan.json")), /outside/u);
  await assert.rejects(writePlanOutsideHost(plan, path.join(bundle, "plan.json")), /outside/u);
  const output = path.join(root, "review/plan.json");
  await writePlanOutsideHost(plan, output);
  const original = await readFile(output);
  await assert.rejects(writePlanOutsideHost(plan, output), /EEXIST/u);
  assert.deepEqual(await readFile(output), original);
  assert.deepEqual(await readdir(host), []);
});

test("a plan output symlink ancestor cannot create directories inside the host", async t => {
  const { root, bundle, host } = await fixture(t);
  const plan = await createInstallationPlan(bundle, host);
  await symlink(host, path.join(root, "alias"));
  await assert.rejects(writePlanOutsideHost(plan, path.join(root, "alias/nested/plan.json")), /ordinary directory/u);
  assert.deepEqual(await readdir(host), []);
});

test("package validation rejects tampering, extra files and package symlinks", async t => {
  const { bundle } = await fixture(t);
  await validatePackage(bundle);
  await put(bundle, "overlay/app/heat/route.ts", "tampered");
  await assert.rejects(validatePackage(bundle), /integrity/u);
  const extra = await fixture(t);
  await put(extra.bundle, "unlisted.txt", "unlisted");
  await assert.rejects(validatePackage(extra.bundle), /unlisted/u);
  const linked = await fixture(t);
  await rm(path.join(linked.bundle, "overlay/app/heat/route.ts"));
  await put(linked.root, "outside.txt", "private content must not be read");
  await symlink(path.join(linked.root, "outside.txt"), path.join(linked.bundle, "overlay/app/heat/route.ts"));
  await assert.rejects(validatePackage(linked.bundle), /ordinary file/u);
});

test("manifest destination traversal is rejected even with a recomputed package digest", async t => {
  for (const bad of ["../outside", "/absolute", "path\\escape", "a/./b", "a//b", "a/../b"]) assert.throws(() => relativePath(bad), /Unsafe/u);
  const { bundle, manifest } = await fixture(t);
  manifest.files[0].destination = "../host/package.json";
  manifest.packageId = packageDigest(manifest);
  await put(bundle, "heat-host-manifest.json", json(manifest));
  await assert.rejects(validatePackage(bundle), /Unsafe/u);
});

test("valid subpath assets include lazy modules, CSS icons and a scoped app manifest", async t => {
  const root = await assetFixture(t);
  const verified = await verifyHostAssets(root);
  assert.equal(verified.base, "/heat/"); assert.equal(verified.modules, 3);
  assert.ok(verified.checkedReferences >= 10);
});

test("JavaScript prose containing import/export words is not mistaken for an asset", async t => {
  const root = await assetFixture(t);
  await put(root, "assets/lazy.js", 'export const message = "export from \\\"not-an-asset\\\""; const status = "import";');
  assert.equal((await verifyHostAssets(root)).modules, 3);
});

test("root HTML asset paths are rejected", async t => {
  const root = await assetFixture(t);
  await put(root, "index.html", '<script type="module" src="/assets/main.js"></script>');
  await assert.rejects(verifyHostAssets(root), /escapes/u);
});

test("missing lazy modules and CSS assets are rejected", async t => {
  const root = await assetFixture(t);
  await rm(path.join(root, "assets/lazy.js"));
  await assert.rejects(verifyHostAssets(root), /Missing host asset/u);
  const cssRoot = await assetFixture(t);
  await put(cssRoot, "assets/main.css", '.icon{background:url("missing.svg")}');
  await assert.rejects(verifyHostAssets(cssRoot), /Missing host asset/u);
});

test("unscoped web manifest and external manifest icons are rejected", async t => {
  const root = await assetFixture(t);
  await put(root, "manifest.webmanifest", json({ id: "/", start_url: "/", scope: "/", icons: [] }));
  await assert.rejects(verifyHostAssets(root), /within \/heat\//u);
  assert.throws(() => scopedWebManifest({ icons: [{ src: "https://other.example/icon.svg" }] }), /locally/u);
});

test("the portable CLI reports conflicts with exit 2 and never changes host bytes", async t => {
  const { root, bundle, host } = await fixture(t);
  await put(host, "app/heat/route.ts", "current host implementation");
  const output = path.join(root, "plan.json");
  const result = spawnSync(process.execPath, [path.join(ROOT, "scripts/host-install-plan.mjs"), "--package", bundle, "--target", host, "--output", output], { encoding: "utf8" });
  assert.equal(result.status, 2, result.stderr);
  const plan = JSON.parse(await readFile(output, "utf8"));
  assert.equal(plan.hostFilesWritten, 0);
  assert.equal(await readFile(path.join(host, "app/heat/route.ts"), "utf8"), "current host implementation");
});
