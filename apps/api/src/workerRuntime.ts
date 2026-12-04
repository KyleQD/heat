import crypto from "node:crypto";
import type { Pool } from "pg";

export type WorkerDatabase = Pick<Pool, "query" | "connect">;
export interface WorkerContext {
  signal: AbortSignal;
}
export interface WorkerJob {
  name: string;
  intervalMs: number;
  initialDelayMs: number;
  run: (
    db: WorkerDatabase,
    context: WorkerContext,
  ) => Promise<{ processed: number; failed?: number } | "skipped">;
}
export interface WorkerOutcome {
  runId: string;
  job: string;
  status: "success" | "failed" | "skipped";
  processed: number;
  failed: number;
  recorded: boolean;
  errorCode?: string;
}

const neverAborted = new AbortController().signal;

function safeErrorCode(error: unknown, signal: AbortSignal): string {
  if (signal.aborted) return "WORKER_ABORTED";
  const code = (error as { code?: unknown })?.code;
  return typeof code === "string" && /^[A-Z0-9_]{3,64}$/.test(code)
    ? code
    : "JOB_FAILED";
}

/** A successful exit requires both the work and its durable job receipt.
 * Error output deliberately excludes raw database/provider messages. */
export async function executeJob(
  db: WorkerDatabase,
  spec: WorkerJob,
  context: WorkerContext = { signal: neverAborted },
): Promise<WorkerOutcome> {
  const outcome: WorkerOutcome = {
    runId: crypto.randomUUID(),
    job: spec.name,
    status: "failed",
    processed: 0,
    failed: 0,
    recorded: false,
  };
  let started = false;
  try {
    context.signal.throwIfAborted();
    const receipt = await db.query(
      "INSERT INTO job_runs (id,job_name) VALUES ($1,$2)",
      [outcome.runId, spec.name],
    );
    if (receipt.rowCount !== 1) throw new Error("Job receipt was not created");
    started = true;
    context.signal.throwIfAborted();
    const result = await spec.run(db, context);
    if (result === "skipped") outcome.status = "skipped";
    else {
      if (
        !Number.isSafeInteger(result.processed) ||
        result.processed < 0 ||
        !Number.isSafeInteger(result.failed ?? 0) ||
        (result.failed ?? 0) < 0
      )
        throw new Error("Invalid bounded job counts");
      outcome.processed = result.processed;
      outcome.failed = result.failed ?? 0;
      outcome.status = outcome.failed > 0 ? "failed" : "success";
      if (outcome.failed > 0) outcome.errorCode = "PARTIAL_JOB_FAILURE";
    }
    context.signal.throwIfAborted();
    const recorded = await db.query(
      "UPDATE job_runs SET status=$2,finished_at=now(),processed=$3,failed=$4,error_summary=$5 WHERE id=$1",
      [
        outcome.runId,
        outcome.status,
        outcome.processed,
        outcome.failed,
        outcome.errorCode ?? null,
      ],
    );
    if (recorded.rowCount !== 1) throw new Error("Job receipt was not saved");
    // The deadline may expire while the completion write is in flight.
    // A late acknowledgement cannot turn a timed-out run into exit zero.
    context.signal.throwIfAborted();
    outcome.recorded = true;
  } catch (error) {
    outcome.status = "failed";
    outcome.failed = Math.max(1, outcome.failed);
    outcome.errorCode = started
      ? safeErrorCode(error, context.signal)
      : "JOB_RECEIPT_UNAVAILABLE";
    if (started) {
      try {
        const recorded = await db.query(
          "UPDATE job_runs SET status='failed',finished_at=now(),processed=$2,failed=$3,error_summary=$4 WHERE id=$1",
          [outcome.runId, outcome.processed, outcome.failed, outcome.errorCode],
        );
        outcome.recorded = recorded.rowCount === 1;
      } catch {
        outcome.recorded = false;
      }
    }
  }
  console.log(JSON.stringify(outcome));
  return outcome;
}

/** Referenced initial timers keep an otherwise idle worker alive. Shutdown
 * cancels every future tick and waits for active work to acknowledge abort. */
export function scheduleWorkerJobs(
  db: WorkerDatabase,
  jobs: readonly WorkerJob[],
): { stop: () => Promise<void> } {
  let stopped = false;
  let stopping: Promise<void> | null = null;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const active = new Map<
    string,
    { controller: AbortController; work: Promise<unknown> }
  >();
  const tick = (job: WorkerJob) => {
    if (stopped || active.has(job.name)) return;
    const controller = new AbortController();
    const work = executeJob(db, job, { signal: controller.signal }).finally(
      () => active.delete(job.name),
    );
    active.set(job.name, { controller, work });
  };
  for (const job of jobs) {
    if (
      !Number.isInteger(job.initialDelayMs) ||
      job.initialDelayMs < 0 ||
      !Number.isInteger(job.intervalMs) ||
      job.intervalMs < 1
    )
      throw new Error("Invalid worker schedule");
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (stopped) return;
      tick(job);
      timers.add(setInterval(() => tick(job), job.intervalMs));
    }, job.initialDelayMs);
    timers.add(timer);
  }
  return {
    stop: () => {
      if (stopping) return stopping;
      stopped = true;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      for (const task of active.values())
        task.controller.abort(new Error("Worker stopping"));
      stopping = Promise.allSettled(
        [...active.values()].map((task) => task.work),
      ).then(() => undefined);
      return stopping;
    },
  };
}

export type WorkerCommand =
  | { mode: "serve" | "list" | "help" }
  | { mode: "once"; job: string; timeoutMs: number };
export function parseWorkerCommand(
  args: readonly string[],
  jobs: readonly Pick<WorkerJob, "name">[],
): WorkerCommand {
  if (args.length === 0) return { mode: "serve" };
  if (args.length === 1 && args[0] === "--list") return { mode: "list" };
  if (args.length === 1 && args[0] === "--help") return { mode: "help" };
  if (
    args[0] !== "--once" ||
    !args[1] ||
    !jobs.some((job) => job.name === args[1]) ||
    (args.length !== 2 && args.length !== 4)
  )
    throw new Error("Use --once followed by one listed job name");
  if (
    args.length === 4 &&
    (args[2] !== "--timeout-ms" || !/^\d+$/.test(args[3]!))
  )
    throw new Error("Use a bounded --timeout-ms value");
  const timeoutMs = args.length === 4 ? Number(args[3]) : 60_000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 300_000)
    throw new Error("Timeout must be 1000–300000 milliseconds");
  return { mode: "once", job: args[1], timeoutMs };
}
