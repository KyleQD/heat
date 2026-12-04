import path from "node:path";
import { fileURLToPath } from "node:url";
import { createInstallationPlan, json, writePlanOutsideHost } from "./host-lib.mjs";

export function parsePlanArgs(args) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const name = args[i];
    if (!["--package", "--target", "--output"].includes(name) || !args[i + 1] || args[i + 1].startsWith("--")) throw new Error("Usage: node scripts/host-install-plan.mjs --package <package-directory> --target <current-host-checkout> --output <new-plan.json>");
    const key = name.slice(2);
    if (Object.hasOwn(options, key)) throw new Error(`Duplicate option: ${name}`);
    options[key] = args[++i];
  }
  if (!options.package || !options.target || !options.output) throw new Error("Explicit --package, --target and --output paths are required. This tool only plans; there is no apply mode.");
  return options;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parsePlanArgs(process.argv.slice(2));
    const plan = await createInstallationPlan(options.package, options.target);
    const output = await writePlanOutsideHost(plan, options.output);
    console.log(json({ output, dryRun: true, hostFilesWritten: 0, packageId: plan.packageId, counts: plan.counts, routeConflicts: plan.routeConflicts.length, requiresSourceReview: plan.requiresSourceReview }));
    if (plan.hasConflicts) process.exitCode = 2;
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
