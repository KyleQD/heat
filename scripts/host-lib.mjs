import { createHash } from "node:crypto";
import { lstat, readFile, readdir, realpath, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";

export const HOST_BASE = "/heat/";
export const HOST_API_BASE = "/api/heat";
export const HOST_REFERENCE = {
  repository: "KyleQD/Flow",
  revision: "08347d600da934626c02af88d0c1e67efdcfe52d",
  authority: "Reference source only; current host checkout and deployment must be confirmed separately.",
  files: [
    { path: "lib/auth/api-auth.ts", gitBlob: "ed8abd758bffca4f5dea80dea46b782c28ea7f2f" },
    { path: "lib/auth/admin-context.ts", gitBlob: "e16a6a25c63eebf0bcbed520c8e6e0650f673d80" },
    { path: "lib/organizations/identity.ts", gitBlob: "10ebe27d46aa5247b68711cb62320eedc6ea2a36" },
  ],
};

export function sha256(bytes) { return createHash("sha256").update(bytes).digest("hex"); }
export function gitBlob(bytes) { return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex"); }
export function json(value) { return `${JSON.stringify(value, null, 2)}\n`; }

export function relativePath(value) {
  if (typeof value !== "string" || !value || value.includes("\\") || value.includes("\0") || path.posix.isAbsolute(value)
    || value.split("/").some(part => !part || part === "." || part === "..")) throw new Error(`Unsafe package path: ${String(value)}`);
  return value;
}

export function isInside(candidate, root) {
  const rel = path.relative(path.resolve(root), path.resolve(candidate));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

export async function checkedDirectory(directory) {
  const resolved = path.resolve(directory);
  const stat = await lstat(resolved);
  if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(resolved) !== resolved) throw new Error(`Use an ordinary directory without symlink ancestors: ${resolved}`);
  return resolved;
}

/** Create missing output parents only after checking each existing ancestor. */
export async function safeMkdirTree(directory) {
  const resolved = path.resolve(directory);
  const parsed = path.parse(resolved);
  let current = parsed.root;
  for (const part of resolved.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    let stat;
    try { stat = await lstat(current); }
    catch (error) {
      if (error.code !== "ENOENT") throw error;
      await mkdir(current);
      stat = await lstat(current);
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`Output parent is not an ordinary directory: ${current}`);
  }
  return checkedDirectory(resolved);
}

/** Inspect each component before reading: a target symlink is a conflict, never followed. */
export async function inspectPath(root, relative) {
  const parts = relativePath(relative).split("/");
  let current = root;
  for (let index = 0; index < parts.length; index++) {
    current = path.join(current, parts[index]);
    let stat;
    try { stat = await lstat(current); }
    catch (error) { if (error.code === "ENOENT") return { kind: "missing" }; throw error; }
    if (stat.isSymbolicLink()) return { kind: "symlink", at: parts.slice(0, index + 1).join("/") };
    if (index < parts.length - 1 && !stat.isDirectory()) return { kind: "blocked-parent", at: parts.slice(0, index + 1).join("/") };
    if (index === parts.length - 1) return { kind: stat.isFile() ? "file" : stat.isDirectory() ? "directory" : "special", bytes: stat.size, absolute: current };
  }
  throw new Error("An empty path cannot be inspected.");
}

export async function walkFiles(root, prefix = "") {
  const results = [];
  const folder = prefix ? path.join(root, relativePath(prefix)) : root;
  for (const entry of (await readdir(folder, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name, "en"))) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    relativePath(relative);
    if (entry.isSymbolicLink()) throw new Error(`Symlinks cannot enter a host package: ${relative}`);
    if (entry.isDirectory()) results.push(...await walkFiles(root, relative));
    else if (entry.isFile()) results.push(relative);
    else throw new Error(`Unsupported package file: ${relative}`);
  }
  return results;
}

export async function fileHash(root, relative) {
  const inspected = await inspectPath(root, relative);
  if (inspected.kind !== "file") throw new Error(`Expected an ordinary file: ${relative} (${inspected.kind})`);
  const bytes = await readFile(inspected.absolute);
  return { path: relative, bytes: bytes.length, sha256: sha256(bytes), gitBlob: gitBlob(bytes) };
}

export function packageDigest(manifest) {
  const { packageId, ...body } = manifest;
  return sha256(json(body));
}

function allowedDestination(destination) {
  relativePath(destination);
  return ["public/heat/", "integrations/flow/", "vendor/heat/packages/"].some(prefix => destination.startsWith(prefix))
    || ["app/heat/route.ts", "app/heat/connect/route.ts", "app/api/heat/[...path]/route.ts", "components/discover/heat-shelf.tsx"].includes(destination);
}

export async function validatePackage(packageRoot) {
  packageRoot = await checkedDirectory(packageRoot);
  const manifestFile = await inspectPath(packageRoot, "heat-host-manifest.json");
  if (manifestFile.kind !== "file" || manifestFile.bytes > 2_000_000) throw new Error("Missing or oversized host package manifest.");
  const manifest = JSON.parse(await readFile(manifestFile.absolute, "utf8"));
  if (manifest.schemaVersion !== 1 || manifest.kind !== "heat-next-host-package" || !Array.isArray(manifest.files)
    || manifest.files.length > 2000 || !/^[a-f0-9]{64}$/.test(manifest.packageId ?? "") || packageDigest(manifest) !== manifest.packageId) throw new Error("Host package manifest is invalid or has changed.");
  const paths = new Set(), destinations = new Set();
  let totalBytes = 0;
  for (const file of manifest.files) {
    relativePath(file.path);
    if (paths.has(file.path) || file.path === "heat-host-manifest.json" || !/^[a-f0-9]{64}$/.test(file.sha256 ?? "")
      || !Number.isSafeInteger(file.bytes) || file.bytes < 0) throw new Error("Invalid or duplicate package file entry.");
    paths.add(file.path);
    totalBytes += file.bytes;
    if (totalBytes > 100_000_000) throw new Error("Host package exceeds its bounded size.");
    if (file.destination !== undefined) {
      if (!allowedDestination(file.destination) || file.path !== `overlay/${file.destination}` || destinations.has(file.destination)) throw new Error("Unsafe or duplicate host destination.");
      destinations.add(file.destination);
    }
    const actual = await fileHash(packageRoot, file.path);
    if (actual.sha256 !== file.sha256 || actual.bytes !== file.bytes) throw new Error(`Package integrity check failed: ${file.path}`);
  }
  const actualFiles = await walkFiles(packageRoot);
  if (actualFiles.some(file => file !== "heat-host-manifest.json" && !paths.has(file)) || actualFiles.length !== paths.size + 1) throw new Error("The host package contains unlisted or missing files.");
  return manifest;
}

/** Verify every local HTML/CSS/module/manifest asset against the emitted subpath. */
export async function verifyHostAssets(webRoot, base = HOST_BASE) {
  if (base !== HOST_BASE) throw new Error("This package uses the fixed /heat/ host mount.");
  const files = await walkFiles(webRoot);
  const available = new Set(files);
  const origin = "https://heat-package.invalid";
  let references = 0;
  function check(ref, from, allowRemote = false) {
    if (!ref || ref.startsWith("#") || ref.startsWith("data:")) return;
    const url = new URL(ref, `${origin}${base}${from}`);
    if (url.origin !== origin) {
      if (allowRemote && url.protocol === "https:") return;
      throw new Error(`External asset is not packaged: ${ref} in ${from}`);
    }
    if (!url.pathname.startsWith(base)) throw new Error(`Asset escapes /heat/: ${ref} in ${from}`);
    const relative = decodeURIComponent(url.pathname.slice(base.length));
    relativePath(relative);
    if (!available.has(relative)) throw new Error(`Missing host asset: ${ref} in ${from}`);
    references++;
  }
  if (!available.has("index.html") || !available.has("manifest.webmanifest") || !available.has(".vite/manifest.json")) throw new Error("The host build is missing an entry or manifest.");
  const html = await readFile(path.join(webRoot, "index.html"), "utf8");
  for (const match of html.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/gu)) check(match[1], "index.html");
  const graph = JSON.parse(await readFile(path.join(webRoot, ".vite/manifest.json"), "utf8"));
  if (!Object.values(graph).some(entry => entry.isEntry)) throw new Error("The build has no entry module.");
  for (const entry of Object.values(graph)) {
    check(`${base}${entry.file}`, "index.html");
    for (const asset of [...(entry.css ?? []), ...(entry.assets ?? [])]) check(`${base}${asset}`, "index.html");
    for (const dependency of [...(entry.imports ?? []), ...(entry.dynamicImports ?? [])]) {
      if (!graph[dependency]) throw new Error(`Unresolved build module: ${dependency}`);
    }
  }
  for (const file of files) {
    if (file.endsWith(".css")) {
      const css = await readFile(path.join(webRoot, file), "utf8");
      for (const match of css.matchAll(/url\(\s*["']?([^\s"')]+)["']?\s*\)/gu)) check(match[1], file, true);
    } else if (file.endsWith(".js")) {
      const code = await readFile(path.join(webRoot, file), "utf8");
      // Parse JavaScript: quoted prose and minified object keys are not imports.
      // Only the build verifier loads TypeScript; the portable planner has no deps.
      const ts = await import("typescript");
      const syntax = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
      if (syntax.parseDiagnostics.length) throw new Error(`Emitted module cannot be parsed: ${file}`);
      function visit(node) {
        if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) check(node.moduleSpecifier.text, file);
        if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) check(node.arguments[0].text, file);
        ts.forEachChild(node, visit);
      }
      visit(syntax);
      if (/["']\/assets\//u.test(code)) throw new Error(`Root-mounted asset literal remains in ${file}`);
    }
  }
  const pwa = JSON.parse(await readFile(path.join(webRoot, "manifest.webmanifest"), "utf8"));
  if (pwa.start_url !== base || pwa.scope !== base || pwa.id !== base) throw new Error("Web manifest must launch and stay within /heat/.");
  for (const image of [...(pwa.icons ?? []), ...(pwa.screenshots ?? [])]) check(image.src, "manifest.webmanifest");
  return { base, entry: `${base}index.html`, manifestScope: pwa.scope, modules: Object.keys(graph).length, checkedReferences: references, files: files.length };
}

export function scopedWebManifest(original) {
  const resolveImage = image => {
    const url = new URL(image.src, "https://heat-package.invalid/");
    if (url.origin !== "https://heat-package.invalid") throw new Error("Host manifest images must be packaged locally.");
    const local = decodeURIComponent(url.pathname.replace(/^\//u, ""));
    relativePath(local);
    return { ...image, src: `${HOST_BASE}${local}` };
  };
  return { ...original, id: HOST_BASE, start_url: HOST_BASE, scope: HOST_BASE,
    icons: (original.icons ?? []).map(resolveImage),
    ...(original.screenshots ? { screenshots: original.screenshots.map(resolveImage) } : {}),
  };
}

export async function createInstallationPlan(packageRoot, targetRoot) {
  packageRoot = await checkedDirectory(packageRoot);
  targetRoot = await checkedDirectory(targetRoot);
  if (isInside(packageRoot, targetRoot) || isInside(targetRoot, packageRoot)) throw new Error("Package and host target must be separate directories.");
  const manifest = await validatePackage(packageRoot);
  const entries = [];
  for (const file of manifest.files.filter(file => file.destination)) {
    const target = await inspectPath(targetRoot, file.destination);
    if (target.kind === "missing") entries.push({ path: file.destination, action: "add", packageSha256: file.sha256 });
    else if (target.kind === "file") {
      const hash = await fileHash(targetRoot, file.destination);
      entries.push({ path: file.destination, action: hash.sha256 === file.sha256 ? "identical" : "conflict", packageSha256: file.sha256, targetSha256: hash.sha256,
        ...(hash.sha256 === file.sha256 ? {} : { reason: "Existing host file differs. Review and merge it manually; this planner never overwrites it." }) });
    } else entries.push({ path: file.destination, action: "conflict", reason: `Target is ${target.kind}${target.at ? ` at ${target.at}` : ""}.` });
  }
  const compatibility = [];
  for (const reference of HOST_REFERENCE.files) {
    const target = await inspectPath(targetRoot, reference.path);
    if (target.kind !== "file") compatibility.push({ path: reference.path, status: "missing-or-blocked", reason: target.kind });
    else {
      const hash = await fileHash(targetRoot, reference.path);
      compatibility.push({ path: reference.path, status: hash.gitBlob === reference.gitBlob ? "matches-reference" : "changed-review-required", sha256: hash.sha256, gitBlob: hash.gitBlob, referenceGitBlob: reference.gitBlob });
    }
  }
  const routeConflicts = [];
  for (const route of ["app/heat/page.tsx", "app/heat/page.ts", "app/heat/page.jsx", "app/heat/page.js", "app/heat/route.js", "app/heat/connect/page.tsx", "app/api/heat/[[...path]]/route.ts"]) {
    if ((await inspectPath(targetRoot, route)).kind !== "missing") routeConflicts.push({ path: route, reason: "Existing page or alternate route overlaps a proposed route. Resolve the route tree before integration." });
  }
  const counts = Object.fromEntries(["add", "identical", "conflict"].map(action => [action, entries.filter(entry => entry.action === action).length]));
  return {
    schemaVersion: 1, kind: "heat-host-installation-plan", dryRun: true,
    packageId: manifest.packageId, heatRevision: manifest.source.revision,
    packageRoot, targetRoot, hostFilesWritten: 0,
    counts, entries, routeConflicts, compatibility,
    hasConflicts: counts.conflict > 0 || routeConflicts.length > 0,
    requiresSourceReview: compatibility.some(file => file.status !== "matches-reference"),
    authority: HOST_REFERENCE.authority,
    manualChanges: manifest.integration,
  };
}

export async function writePlanOutsideHost(plan, output) {
  output = path.resolve(output);
  if (isInside(output, plan.targetRoot) || isInside(output, plan.packageRoot)) throw new Error("Plan output must be outside both the host checkout and package.");
  await safeMkdirTree(path.dirname(output));
  // Exclusive creation also protects a previously reviewed plan.
  await writeFile(output, json(plan), { flag: "wx" });
  return output;
}
