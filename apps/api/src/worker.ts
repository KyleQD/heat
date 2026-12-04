/**
 * HEAT-C010 — scheduled job runtime.
 *
 * A dedicated process (never the request-serving replicas) owns periodic
 * work so API latency stays independent of batch load:
 *
 *   provider_refresh   Ticketmaster ingestion, flag-gated, every 6h
 *   stale_source_sweep Deactivate provider sources not synced in 7 days
 *   session_cleanup    Purge expired/revoked sessions past retention
 *
 * Every run writes a `job_runs` row (name, run window, processed, failed,
 * error summary) — the ops contract in doc 05 §C010. Jobs skip rather than
 * overlap: each spec tracks its own in-flight promise.
 */
import { loadEnv } from "./env.js";
import { getPool, closePool } from "./db/pool.js";
import { orchestrateTicketmasterIngestion } from "./modules/ingestion/orchestrator.js";
import {
  connectSharedCache,
  type SharedCacheClient,
} from "./lib/sharedCache.js";
import { MapResponseCache } from "./modules/map/mapCache.js";
import { refreshEventHeatModel } from "./modules/heat/engine.js";
import {
  executeJob,
  parseWorkerCommand,
  scheduleWorkerJobs,
  type WorkerJob,
} from "./workerRuntime.js";

// Exposed for operational tests / one-shot manual runs.
export { executeJob, JOBS };

const HOUR = 3_600_000;

let providerCacheClient: Promise<SharedCacheClient | null> | null = null;
async function invalidateProviderMapViews(): Promise<void> {
  // The worker and API replicas share this epoch when Redis is configured.
  // Without a shared cache, API responses retain their bounded 15–60s TTL.
  if (!process.env.REDIS_URL) return;
  providerCacheClient ??= connectSharedCache(process.env.REDIS_URL);
  const shared = await providerCacheClient;
  if (shared) await new MapResponseCache(Date.now, shared).invalidateAll();
}

/** HEAT-D005 — real transport with status-code propagation so the adapter's
 * retry/backoff can distinguish 429/quota from transient 5xx. */
const httpTransport = async (
  url: string,
  signal: AbortSignal,
): Promise<unknown> => {
  const res = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
  });
  if (!res.ok) {
    const err = new Error(`ticketmaster ${res.status}`) as Error & {
      statusCode?: number;
    };
    err.statusCode = res.status;
    throw err;
  }
  return res.json();
};

const JOBS: WorkerJob[] = [
  {
    name: "heat_model_refresh",
    intervalMs: 5 * 60_000,
    initialDelayMs: 5_000,
    run: async (db, context) => {
      const result = await refreshEventHeatModel(db, 200, context.signal);
      if (result.processed > 0) await invalidateProviderMapViews();
      return result;
    },
  },
  {
    // HEAT-D007 — tier 1: the imminent window (next 72h) is what users see
    // NOW; it refreshes every 6h so cancellations propagate fast.
    name: "provider_refresh_imminent",
    intervalMs: 6 * HOUR,
    initialDelayMs: 30_000,
    run: async (db, context) => {
      const flags = await db.query<{ key: string; enabled: boolean }>(
        "SELECT key, enabled FROM feature_flag_overrides WHERE key='ticketmaster_enabled'",
      );
      if (flags.rows[0]?.enabled !== true) return "skipped";
      const apiKey = process.env.TICKETMASTER_API_KEY;
      if (!apiKey) return "skipped";
      const outcome = await orchestrateTicketmasterIngestion(db, {
        apiKey,
        transport: (url) => httpTransport(url, context.signal),
        signal: context.signal,
        timeWindow: {
          start: new Date(),
          end: new Date(Date.now() + 72 * HOUR),
        },
        onCanonicalChange: invalidateProviderMapViews,
      });
      return { processed: outcome.received, failed: outcome.failed };
    },
  },
  {
    // HEAT-D007 — tier 2: the 72h–30d horizon refreshes weekly; supply
    // discovery for future planning, tolerant of drift.
    name: "provider_refresh_horizon",
    intervalMs: 7 * 24 * HOUR,
    initialDelayMs: 10 * 60_000,
    run: async (db, context) => {
      const flags = await db.query<{ key: string; enabled: boolean }>(
        "SELECT key, enabled FROM feature_flag_overrides WHERE key='ticketmaster_enabled'",
      );
      if (flags.rows[0]?.enabled !== true) return "skipped";
      const apiKey = process.env.TICKETMASTER_API_KEY;
      if (!apiKey) return "skipped";
      const outcome = await orchestrateTicketmasterIngestion(db, {
        apiKey,
        transport: (url) => httpTransport(url, context.signal),
        signal: context.signal,
        timeWindow: {
          start: new Date(Date.now() + 72 * HOUR),
          end: new Date(Date.now() + 30 * 24 * HOUR),
        },
        onCanonicalChange: invalidateProviderMapViews,
      });
      return { processed: outcome.received, failed: outcome.failed };
    },
  },
  {
    // HEAT-D003 — raw provider payloads are evidence, not product: after 90
    // days without a re-sync the full JSON collapses to a compact marker.
    name: "raw_payload_retention",
    intervalMs: 24 * HOUR,
    initialDelayMs: 5 * 60_000,
    run: async (db) => {
      const { rowCount } = await db.query(
        `UPDATE event_sources
         SET raw_payload = jsonb_build_object(
               'retained_ref', external_event_id,
               'stripped_at', now(),
               'note', 'raw payload past 90-day retention'
             )
         WHERE provider <> 'native'
           AND active
           AND last_synced_at < now() - interval '90 days'
           AND NOT (raw_payload ? 'stripped_at')`,
      );
      return { processed: rowCount ?? 0 };
    },
  },
  {
    name: "stale_source_sweep",
    intervalMs: 1 * HOUR,
    initialDelayMs: 90_000,
    run: async (db) => {
      // Cancellation/postponement freshness (D009 groundwork): provider
      // sources that stopped syncing lose their active vote on canonicals.
      // Native sources are exempt — they have no external lifecycle.
      const { rowCount } = await db.query(
        `UPDATE event_sources SET active = FALSE
         WHERE provider <> 'native' AND active
           AND last_synced_at < now() - interval '7 days'`,
      );
      return { processed: rowCount ?? 0 };
    },
  },
  {
    name: "session_cleanup",
    intervalMs: 1 * HOUR,
    initialDelayMs: 150_000,
    run: async (db) => {
      const { rowCount } = await db.query(
        `DELETE FROM sessions WHERE expires_at < now() - interval '7 days'
           OR revoked_at < now() - interval '30 days'`,
      );
      return { processed: rowCount ?? 0 };
    },
  },
];

export function startWorker(env = loadEnv()): { stop: () => Promise<void> } {
  const db = getPool({ ...env });
  const scheduler = scheduleWorkerJobs(db, JOBS);
  console.log(`[worker] started: ${JOBS.map((j) => j.name).join(", ")}`);
  return {
    stop: async () => {
      await scheduler.stop();
      const shared = await providerCacheClient;
      await shared?.quit?.().catch(() => undefined);
      await closePool();
    },
  };
}

const HELP =
  "Usage: worker.ts [--list | --once JOB [--timeout-ms 1000..300000]]";

export async function runWorkerCommand(
  args: readonly string[],
): Promise<number> {
  let command;
  try {
    command = parseWorkerCommand(args, JOBS);
  } catch {
    console.error(HELP);
    return 2;
  }
  if (command.mode === "help") {
    console.log(HELP);
    return 0;
  }
  if (command.mode === "list") {
    console.log(JSON.stringify({ jobs: JOBS.map((job) => job.name) }));
    return 0;
  }
  const env = loadEnv();
  if (command.mode === "once") {
    const controller = new AbortController();
    const abort = () => controller.abort(new Error("Worker interrupted"));
    process.once("SIGTERM", abort);
    process.once("SIGINT", abort);
    const timeout = setTimeout(
      () => controller.abort(new Error("Worker deadline exceeded")),
      command.timeoutMs,
    );
    // A stuck driver or provider cannot make a deployment probe unbounded.
    const hardDeadline = setTimeout(() => {
      console.error(
        JSON.stringify({
          status: "failed",
          errorCode: "WORKER_DEADLINE_EXCEEDED",
        }),
      );
      process.exit(124);
    }, command.timeoutMs + 10_000);
    try {
      const outcome = await executeJob(
        getPool(env),
        JOBS.find((job) => job.name === command.job)!,
        { signal: controller.signal },
      );
      return outcome.status === "success" && outcome.recorded ? 0 : 1;
    } finally {
      clearTimeout(timeout);
      process.removeListener("SIGTERM", abort);
      process.removeListener("SIGINT", abort);
      const shared = await providerCacheClient;
      await shared?.quit?.().catch(() => undefined);
      await closePool();
      clearTimeout(hardDeadline);
    }
  }
  const worker = startWorker(env);
  return new Promise<number>((resolve) => {
    let stopping = false;
    const shutdown = async () => {
      if (stopping) return;
      stopping = true;
      const deadline = setTimeout(() => {
        console.error(
          JSON.stringify({
            status: "failed",
            errorCode: "WORKER_SHUTDOWN_TIMEOUT",
          }),
        );
        process.exit(1);
      }, 30_000);
      try {
        await worker.stop();
        resolve(0);
      } catch {
        resolve(1);
      } finally {
        clearTimeout(deadline);
        process.removeListener("SIGTERM", shutdown);
        process.removeListener("SIGINT", shutdown);
      }
    };
    process.once("SIGTERM", shutdown);
    process.once("SIGINT", shutdown);
  });
}

// Importing the jobs for tests never starts a process or opens a connection.
if (process.argv[1]?.endsWith("worker.ts")) {
  void runWorkerCommand(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch(() => {
      console.error(
        JSON.stringify({ status: "failed", errorCode: "WORKER_START_FAILED" }),
      );
      process.exitCode = 1;
    });
}
