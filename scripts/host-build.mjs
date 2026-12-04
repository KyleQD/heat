import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { checkedDirectory } from "./host-lib.mjs";

/** Invoked in a fresh child process so ambient public env cannot enter the bundle. */
export async function buildHostWeb(root, outDir, envDir) {
  const insideRoot = directory => {
    const relative = path.relative(root, directory);
    return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
  };
  if (insideRoot(outDir) || insideRoot(envDir) || outDir === envDir) throw new Error("Build staging directories must be separate new directories outside the HEAT checkout.");
  await checkedDirectory(path.dirname(outDir));
  await checkedDirectory(path.dirname(envDir));
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("VITE_") || key.startsWith("HEAT_HOST_BUILD_PUBLIC_")) delete process.env[key];
  }
  await mkdir(outDir);
  await mkdir(envDir);
  const checked = spawnSync(process.execPath, [path.join(root, "node_modules/typescript/bin/tsc"), "--noEmit", "-p", path.join(root, "apps/web/tsconfig.json")], { cwd: root, stdio: "inherit" });
  if (checked.error) throw checked.error;
  if (checked.status !== 0) throw new Error("The HEAT web typecheck failed; no host package was produced.");
  // Resolve the web workspace's declared Vite, not Vitest's older hoisted copy.
  const webRequire = createRequire(path.join(root, "apps/web/package.json"));
  const { build } = await import(pathToFileURL(webRequire.resolve("vite")).href);
  await build({
    root: path.join(root, "apps/web"),
    configFile: path.join(root, "apps/web/vite.config.ts"),
    base: "/heat/",
    // An empty, package-owned directory excludes .env.local and all other host files.
    envDir,
    envPrefix: "HEAT_HOST_BUILD_PUBLIC_",
    mode: "production",
    define: {
      "import.meta.env.VITE_HEAT_API_BASE": JSON.stringify("/api/heat"),
      "import.meta.env.VITE_HEAT_HOST_SIGN_IN_URL": JSON.stringify("/heat/connect"),
      "import.meta.env.VITE_HEAT_DEMO": JSON.stringify("false"),
      "import.meta.env.VITE_HEAT_MAP_ENDPOINT": "undefined",
      "import.meta.env.VITE_HEAT_SOURCE_SETTINGS_URL": "undefined",
      "import.meta.env.VITE_HEAT_MAP_STYLE": "undefined",
      "import.meta.env.VITE_HEAT_RASTER_TILE_URL": "undefined",
      "import.meta.env.VITE_HEAT_RASTER_ATTRIBUTION": "undefined",
    },
    build: { outDir, emptyOutDir: false, manifest: true, sourcemap: false },
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [root, outDir, envDir] = process.argv.slice(2);
  if (!root || !outDir || !envDir || ![root, outDir, envDir].every(path.isAbsolute)) {
    console.error("host-build is an internal build worker. Use scripts/host-package.mjs --output <new-directory>.");
    process.exitCode = 1;
  } else {
    try { await buildHostWeb(root, outDir, envDir); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  }
}
