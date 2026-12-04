import { mkdir, readFile, writeFile, copyFile, cp, rm } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileHash, HOST_API_BASE, HOST_BASE, HOST_REFERENCE, isInside, json, packageDigest, safeMkdirTree, scopedWebManifest, sha256, validatePackage, verifyHostAssets, walkFiles } from "./host-lib.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const INTEGRATION_FILES = [
  "integrations/flow/HeatWidget.tsx", "integrations/flow/heat-proxy.server.ts",
  "integrations/flow/identity.server.ts", "integrations/flow/ticket-bridge.server.ts",
  "integrations/flow/next-host/binding.ts", "integrations/flow/next-host/gateway.server.ts",
];
const ROUTES = [
  ["integrations/flow/next-host/routes/api-route.ts", "app/api/heat/[...path]/route.ts"],
  ["integrations/flow/next-host/routes/connect-route.ts", "app/heat/connect/route.ts"],
  ["integrations/flow/packaging/heat-entry.ts", "app/heat/route.ts"],
  ["integrations/flow/packaging/DiscoverHeatShelf.tsx", "components/discover/heat-shelf.tsx"],
];

function git(args) {
  const result = spawnSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 10_000_000 });
  if (result.error || result.status !== 0) throw new Error(`Cannot establish the HEAT source revision (${args[0]}).`);
  return result.stdout.trim();
}

export function parsePackageArgs(args) {
  const options = { signInPath: "/flow/login" };
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (!["--output", "--sign-in-path"].includes(key) || !args[i + 1] || args[i + 1].startsWith("--")) throw new Error("Usage: node scripts/host-package.mjs --output <new-directory> [--sign-in-path /flow/login]");
    const property = key === "--output" ? "output" : "signInPath";
    if (seen.has(key)) throw new Error(`Duplicate option: ${key}`);
    seen.add(key);
    options[property] = args[++i];
  }
  if (!options.output) throw new Error("An explicit --output directory is required.");
  if (!/^\/(?!\/)[A-Za-z0-9/_-]+$/u.test(options.signInPath)) throw new Error("Use a fixed same-origin sign-in path without a query or fragment.");
  return options;
}

async function sourceInputs() {
  const files = new Set([
    "package.json", "package-lock.json", "tsconfig.base.json", "apps/web/package.json", "apps/web/tsconfig.json",
    "apps/web/vite.config.ts", "apps/web/index.html", "apps/web/README.md",
    ...INTEGRATION_FILES, ...ROUTES.map(([source]) => source),
    "integrations/flow/README.md", "integrations/flow/next-host/README.md", "integrations/flow/packaging/README.md",
    "scripts/host-package.mjs", "scripts/host-install-plan.mjs", "scripts/host-lib.mjs", "scripts/host-build.mjs",
  ]);
  for (const directory of ["apps/web/src", "apps/web/public", "packages/intelligence/src", "packages/widget/src"]) {
    for (const file of await walkFiles(path.join(ROOT, directory))) files.add(`${directory}/${file}`);
  }
  for (const name of ["intelligence", "widget"]) for (const file of ["package.json", "tsconfig.json", "README.md"]) files.add(`packages/${name}/${file}`);
  const headFiles = new Map(git(["ls-tree", "-r", "HEAD"]).split("\n").flatMap(line => {
    const match = line.match(/^\d+ blob ([a-f0-9]+)\t(.+)$/u);
    return match ? [[match[2], match[1]]] : [];
  }));
  const inputs = [];
  for (const file of [...files].sort()) {
    const hash = await fileHash(ROOT, file);
    inputs.push({ ...hash, atRevision: headFiles.get(file) === hash.gitBlob });
  }
  return inputs;
}

export async function createHostPackage(options) {
  const output = path.resolve(options.output);
  if (isInside(output, ROOT)) throw new Error("Package output must be outside the HEAT checkout.");
  await safeMkdirTree(path.dirname(output));
  // Exclusive ownership of a new output directory. Existing packages are never emptied.
  await mkdir(output);
  const revision = git(["rev-parse", "HEAD"]);
  const revisionTime = git(["show", "-s", "--format=%cI", "HEAD"]);
  const inputs = await sourceInputs();
  const inputFingerprint = sha256(json(inputs));
  const mappings = new Map();
  async function put(relative, bytes, source) {
    const destination = path.join(output, relative);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, bytes, { flag: "wx" });
    if (source) mappings.set(relative, source);
  }
  async function copy(source, relative) {
    const destination = path.join(output, relative);
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(path.join(ROOT, source), destination, constants.COPYFILE_EXCL);
    mappings.set(relative, source);
  }
  const webOutput = path.join(output, ".build-web"), envDirectory = path.join(output, ".build-env");
  const build = spawnSync(process.execPath, [path.join(ROOT, "scripts/host-build.mjs"), ROOT, webOutput, envDirectory], { cwd: ROOT, stdio: "inherit" });
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error("Host web build failed. The reserved output is incomplete; use a new output directory after fixing the error.");
  const pwaPath = path.join(webOutput, "manifest.webmanifest");
  const pwa = scopedWebManifest(JSON.parse(await readFile(pwaPath, "utf8")));
  await writeFile(pwaPath, json(pwa));
  const assetVerification = await verifyHostAssets(webOutput);
  for (const file of await walkFiles(webOutput)) {
    await put(file === ".vite/manifest.json" ? "verification/vite-manifest.json" : `overlay/public/heat/${file}`, await readFile(path.join(webOutput, file)));
  }
  await rm(webOutput, { recursive: true });
  await rm(envDirectory, { recursive: true });
  for (const source of INTEGRATION_FILES) await copy(source, `overlay/${source}`);
  for (const [source, destination] of ROUTES) await copy(source, `overlay/${destination}`);
  const ts = await import("typescript");
  for (const name of ["intelligence", "widget"]) {
    const packageRoot = `packages/${name}`, destination = `overlay/vendor/heat/packages/${name}`;
    for (const file of await walkFiles(path.join(ROOT, packageRoot, "src"))) {
      if (file.endsWith(".test.ts")) continue;
      await copy(`${packageRoot}/src/${file}`, `${destination}/src/${file}`);
      if (file.endsWith(".ts") && !file.endsWith(".d.ts")) {
        const compiled = ts.transpileModule(await readFile(path.join(ROOT, packageRoot, "src", file), "utf8"), {
          fileName: file, reportDiagnostics: true,
          compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, newLine: ts.NewLineKind.LineFeed },
        });
        if (compiled.diagnostics?.some(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error)) throw new Error(`Cannot emit host runtime module: ${packageRoot}/src/${file}`);
        await put(`${destination}/src/${file.replace(/\.ts$/u, ".js")}`, compiled.outputText, `${packageRoot}/src/${file}`);
      }
    }
    const original = JSON.parse(await readFile(path.join(ROOT, packageRoot, "package.json"), "utf8"));
    const vendored = { name: original.name, version: original.version, private: true, type: original.type,
      main: "src/index.js", types: "src/index.ts", exports: { ".": { types: "./src/index.ts", import: "./src/index.js", default: "./src/index.js" } }, files: ["src"],
      ...(name === "widget" ? { dependencies: { "@heat/intelligence": "file:../intelligence" } } : {}),
      heatSourceRevision: revision };
    await put(`${destination}/package.json`, json(vendored), `${packageRoot}/package.json`);
  }
  // Exercise the actual package exports without the monorepo's TS/Vite resolver.
  const runtimeProbe = path.join(output, ".runtime-check");
  await mkdir(path.join(runtimeProbe, "node_modules/@heat"), { recursive: true });
  for (const name of ["intelligence", "widget"]) await cp(path.join(output, "overlay/vendor/heat/packages", name), path.join(runtimeProbe, "node_modules/@heat", name), { recursive: true, errorOnExist: true, force: false });
  const runtime = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { createDemoDataset } from '@heat/intelligence';
    import { buildHeatEmbedURL, parseHeatMapQuery } from '@heat/widget';
    const fixture = createDemoDataset({ layer: 'events', period: '7d' });
    const url = new URL(buildHeatEmbedURL('https://host.example/heat/', { layer: 'events', mode: 'live', theme: 'flow' }));
    if (!fixture.points.length || url.pathname !== '/heat/' || url.searchParams.get('mode') !== 'live' || parseHeatMapQuery(new URLSearchParams('layer=events')).layer !== 'events') throw new Error('Packaged runtime contract failed');
  `], { cwd: runtimeProbe, stdio: "inherit" });
  if (runtime.error) throw runtime.error;
  if (runtime.status !== 0) throw new Error("The packaged ESM dependencies do not resolve independently of the HEAT checkout.");
  await rm(runtimeProbe, { recursive: true });
  await copy("integrations/flow/packaging/README.md", "README.md");
  await copy("integrations/flow/next-host/README.md", "docs/host-connection.md");
  await copy("integrations/flow/README.md", "docs/source-contracts.md");
  await copy("scripts/host-lib.mjs", "tools/host-lib.mjs");
  await copy("scripts/host-install-plan.mjs", "tools/host-install-plan.mjs");
  await put("host.env.example", [
    "# Server-only placeholders. Provision exact origins, workspace grants and a dedicated secret.",
    "HEAT_HOST_ORIGIN=https://your-flow-host.example", "HEAT_API_ORIGIN=https://your-heat-api.example",
    "HEAT_IDENTITY_ISSUER=flow", "HEAT_IDENTITY_SECRET=REPLACE_WITH_A_DEDICATED_SERVER_SECRET",
    'HEAT_WORKSPACE_BINDINGS=[{"orgId":"REVIEWED_ORGANIZATION_UUID","workspaceId":"PROVISIONED_HEAT_WORKSPACE_UUID","label":"Your organization"}]',
    `HEAT_HOST_SIGN_IN_PATH=${options.signInPath ?? "/flow/login"}`, "HEAT_HOST_RETURN_PATH=/heat/", "",
  ].join("\n"));
  const integration = {
    dependencies: { "@heat/intelligence": "file:./vendor/heat/packages/intelligence", "@heat/widget": "file:./vendor/heat/packages/widget" },
    transpilePackages: ["@heat/intelligence", "@heat/widget"],
    hostRequires: ["next", "react", "server-only", "@/lib/auth/api-auth", "@/lib/auth/admin-context"],
    signInPath: options.signInPath ?? "/flow/login",
    discoverMount: "Import DiscoverHeatShelf from @/components/discover/heat-shelf in the current reviewed Discover component; do not replace that component.",
    sourceProjection: "No public event feed is created. This package shows the existing HEAT public catalog. A Flow public-event projection needs reviewed visibility, canonical aliases, exact venue coordinates, time precision, ticket destinations and withdrawal handling.",
    sourceExport: "The ticket bridge remains a converter. Complete authorized source snapshots, refund quantities, geography and a durable sync runner must be bound separately.",
    hostAuthority: HOST_REFERENCE,
  };
  await put("host-package-changes.json", json(integration));
  // Preserve changed build inputs, including new packaging tools, so a dirty build is reconstructible.
  for (const file of inputs.filter(file => !file.atRevision)) await copy(file.path, `source-overrides/${file.path}`);
  if (git(["rev-parse", "HEAD"]) !== revision || sha256(json(await sourceInputs())) !== inputFingerprint) throw new Error("HEAT source changed during packaging. No valid manifest was issued; rebuild into a new directory.");
  const files = [];
  for (const file of await walkFiles(output)) {
    const { gitBlob: unused, ...hash } = await fileHash(output, file);
    files.push({ ...hash, ...(file.startsWith("overlay/") ? { destination: file.slice("overlay/".length) } : {}), ...(mappings.has(file) ? { source: mappings.get(file) } : {}) });
  }
  const manifest = {
    schemaVersion: 1, kind: "heat-next-host-package",
    source: { revision, revisionTime, inputFingerprint, modifiedInputs: inputs.filter(file => !file.atRevision).map(file => file.path), inputs },
    toolchain: { node: process.version,
      vite: createRequire(path.join(ROOT, "apps/web/package.json"))("vite/package.json").version,
      typescript: createRequire(import.meta.url)("typescript/package.json").version,
      lockfileSha256: inputs.find(file => file.path === "package-lock.json").sha256 },
    build: { base: HOST_BASE, apiBase: HOST_API_BASE, hostSignInURL: "/heat/connect", mode: "live", envFilesLoaded: false },
    assetVerification, runtimeVerification: { format: "esm", intelligence: true, widget: true, isolatedConsumer: true }, integration, files,
  };
  manifest.packageId = packageDigest(manifest);
  await put("heat-host-manifest.json", json(manifest));
  await validatePackage(output);
  return { output, packageId: manifest.packageId, revision, files: files.length, installableFiles: files.filter(file => file.destination).length, modifiedInputs: manifest.source.modifiedInputs, assetVerification };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(json(await createHostPackage(parsePackageArgs(process.argv.slice(2))))); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
