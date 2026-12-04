import { spawn } from "node:child_process";
import { once } from "node:events";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  executeJob,
  parseWorkerCommand,
  scheduleWorkerJobs,
  type WorkerDatabase,
  type WorkerJob,
} from "../src/workerRuntime.js";

const workerPath = resolve(import.meta.dirname, "../src/worker.ts");
const repoRoot = resolve(import.meta.dirname, "../../..");
const fixtureDb = () => ({
  query: vi.fn(async () => ({ rows: [], rowCount: 1 })),
  connect: vi.fn(),
});
const job = (run: WorkerJob["run"]): WorkerJob => ({
  name: "fixture",
  intervalMs: 100,
  initialDelayMs: 10,
  run,
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("worker lifetime and one-shot contract", () => {
  it("keeps the idle process alive until SIGTERM and exits gracefully before any database job", async () => {
    const child = spawn(process.execPath, ["--import", "tsx", workerPath], {
      cwd: repoRoot,
      env: {
        ...process.env,
        NODE_ENV: "test",
        DATABASE_URL: "postgres://unused:unused@127.0.0.1:1/heat",
        REDIS_URL: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    try {
      await new Promise<void>((resolveStarted, reject) => {
        const deadline = setTimeout(
          () => reject(new Error("Worker did not start")),
          3_000,
        );
        child.stdout.on("data", (data) => {
          if (String(data).includes("[worker] started")) {
            clearTimeout(deadline);
            resolveStarted();
          }
        });
        child.once("exit", () => {
          clearTimeout(deadline);
          reject(new Error("Worker exited before startup"));
        });
      });
      await new Promise((resolveTick) => setTimeout(resolveTick, 150));
      expect(child.exitCode).toBeNull();
      child.kill("SIGTERM");
      const [code, signal] = await once(child, "exit");
      expect({ code, signal }).toEqual({ code: 0, signal: null });
    } finally {
      if (child.exitCode === null) child.kill("SIGKILL");
    }
  }, 5_000);

  it("lists jobs without database configuration and rejects an unknown one-shot job", async () => {
    const run = async (args: string[]) => {
      const child = spawn(
        process.execPath,
        ["--import", "tsx", workerPath, ...args],
        {
          cwd: repoRoot,
          env: { ...process.env, NODE_ENV: "production", DATABASE_URL: "" },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let output = "";
      child.stdout.on("data", (data) => {
        output += String(data);
      });
      const [code] = await once(child, "exit");
      return { code, output };
    };
    const listed = await run(["--list"]);
    expect(listed.code).toBe(0);
    expect(JSON.parse(listed.output).jobs).toContain("heat_model_refresh");
    expect((await run(["--once", "not_a_job"])).code).toBe(2);
    expect(
      parseWorkerCommand(
        ["--once", "fixture"],
        [job(async () => ({ processed: 0 }))],
      ),
    ).toEqual({ mode: "once", job: "fixture", timeoutMs: 60_000 });
    expect(() =>
      parseWorkerCommand(
        ["--once", "fixture", "--timeout-ms", "Infinity"],
        [job(async () => ({ processed: 0 }))],
      ),
    ).toThrow();
    expect(() =>
      parseWorkerCommand(
        ["--once", "fixture", "--timeout-ms", "300001"],
        [job(async () => ({ processed: 0 }))],
      ),
    ).toThrow();
  }, 5_000);

  it("prevents overlapping ticks and shutdown cancels future work before draining active work", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    let release!: () => void;
    let calls = 0;
    let activeSignal: AbortSignal | undefined;
    const task = job(async (_db, context) => {
      calls++;
      activeSignal = context.signal;
      await new Promise<void>((resolveWork) => {
        release = resolveWork;
      });
      return { processed: 1 };
    });
    const scheduler = scheduleWorkerJobs(
      fixtureDb() as unknown as WorkerDatabase,
      [task],
    );
    await vi.advanceTimersByTimeAsync(350);
    expect(calls).toBe(1);
    let stopped = false;
    const stopping = scheduler.stop().then(() => {
      stopped = true;
    });
    expect(activeSignal?.aborted).toBe(true);
    expect(stopped).toBe(false);
    release();
    await stopping;
    expect(stopped).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("records partial failures as failures and never exposes raw error messages", async () => {
    const output = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const db = fixtureDb();
    const partial = await executeJob(
      db as unknown as WorkerDatabase,
      job(async () => ({ processed: 3, failed: 1 })),
    );
    expect(partial).toMatchObject({
      status: "failed",
      processed: 3,
      failed: 1,
      recorded: true,
      errorCode: "PARTIAL_JOB_FAILURE",
    });
    const failed = await executeJob(
      db as unknown as WorkerDatabase,
      job(async () => {
        throw new Error("postgres://secret:password@private-host");
      }),
    );
    expect(failed).toMatchObject({
      status: "failed",
      recorded: true,
      errorCode: "JOB_FAILED",
    });
    expect(JSON.stringify(output.mock.calls)).not.toContain("password");
  });

  it("does not execute a job if its durable receipt cannot be created", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const run = vi.fn(async () => ({ processed: 1 }));
    const db = {
      query: vi.fn(async () => {
        throw new Error("No storage");
      }),
      connect: vi.fn(),
    };
    expect(
      await executeJob(db as unknown as WorkerDatabase, job(run)),
    ).toMatchObject({
      status: "failed",
      recorded: false,
      errorCode: "JOB_RECEIPT_UNAVAILABLE",
    });
    expect(run).not.toHaveBeenCalled();
  });

  it("does not execute a job when receipt creation affects no row", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const run = vi.fn(async () => ({ processed: 1 }));
    const db = fixtureDb();
    db.query.mockResolvedValue({ rows: [], rowCount: 0 });

    expect(
      await executeJob(db as unknown as WorkerDatabase, job(run)),
    ).toMatchObject({
      status: "failed",
      recorded: false,
      errorCode: "JOB_RECEIPT_UNAVAILABLE",
    });
    expect(run).not.toHaveBeenCalled();
  });

  it("records a failed outcome when the deadline expires during the completion write", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const controller = new AbortController();
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    const db = {
      query: vi.fn(async (sql: string, values: unknown[]) => {
        calls.push({ sql, values });
        if (sql.includes("SET status=$2")) controller.abort();
        return { rows: [], rowCount: 1 };
      }),
      connect: vi.fn(),
    };

    const outcome = await executeJob(
      db as unknown as WorkerDatabase,
      job(async () => ({ processed: 3 })),
      { signal: controller.signal },
    );

    expect(outcome).toMatchObject({
      status: "failed",
      processed: 3,
      failed: 1,
      recorded: true,
      errorCode: "WORKER_ABORTED",
    });
    expect(calls.at(-1)?.sql).toContain("SET status='failed'");
    expect(calls.at(-1)?.values).toEqual([
      outcome.runId,
      3,
      1,
      "WORKER_ABORTED",
    ]);
  });
});
