import { Worker } from 'worker_threads';
import {
  type CasParseResult,
  CasPdfFormatError,
  CasPdfPasswordError,
} from './casPdfParser.ts';

const MAX_CAS_WORKERS = 2;
const MAX_CAS_QUEUE = 8;
const CAS_WORKER_TIMEOUT_MS = 15_000;

export class CasWorkerBusyError extends Error {
  public readonly statusCode = 503;
  constructor() {
    super('CAS PDF parsing service is busy. Please retry shortly.');
    this.name = 'CasWorkerBusyError';
  }
}

interface PendingJob {
  id: number;
  pdfCopy: Uint8Array<ArrayBuffer>;
  password?: string;
  resolve: (result: CasParseResult) => void;
  reject: (err: Error) => void;
}

interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: CasParseResult;
  errorKind?: 'password' | 'format' | 'internal';
  code?: string;
  message?: string;
}

class CasPdfWorkerPool {
  private readonly idleWorkers: Worker[] = [];
  private readonly liveWorkers = new Set<Worker>();
  private activeCount = 0;
  private totalWorkers = 0;
  private nextJobId = 1;
  private shuttingDown = false;
  private readonly queue: PendingJob[] = [];
  private readonly inFlight = new Map<
    number,
    { worker: Worker; timer: NodeJS.Timeout; resolve: (r: CasParseResult) => void; reject: (e: Error) => void }
  >();

  private spawnWorker(): Worker {
    const workerUrl = new URL('../workers/casPdfWorker.ts', import.meta.url);
    const worker = new Worker(workerUrl);
    this.liveWorkers.add(worker);
    this.totalWorkers = this.liveWorkers.size;

    worker.on('message', (msg: WorkerResponse) => {
      const entry = this.inFlight.get(msg.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.inFlight.delete(msg.id);
      this.releaseWorker(worker);

      if (msg.ok && msg.result) {
        entry.resolve(msg.result);
      } else if (msg.errorKind === 'password') {
        entry.reject(
          new CasPdfPasswordError(
            (msg.code as 'PASSWORD_REQUIRED' | 'INCORRECT_PASSWORD') || 'PASSWORD_REQUIRED',
            msg.message || 'Password required.'
          )
        );
      } else if (msg.errorKind === 'format') {
        entry.reject(
          new CasPdfFormatError(
            (msg.code as 'INVALID_PDF' | 'FILE_TOO_LARGE' | 'NO_TEXT_CONTENT' | 'TOO_MANY_PAGES') ||
              'INVALID_PDF',
            msg.message || 'Invalid PDF format.'
          )
        );
      } else {
        entry.reject(new Error(msg.message || 'Could not parse uploaded CAS PDF.'));
      }
    });

    worker.on('error', (err) => {
      this.drainFailedWorker(worker, err instanceof Error ? err : new Error(String(err)));
    });

    worker.on('exit', (code) => {
      if (code !== 0) {
        this.drainFailedWorker(worker, new Error(`CAS worker exited unexpectedly (code ${code})`));
      }
    });

    return worker;
  }

  private drainFailedWorker(worker: Worker, err: Error): void {
    if (!this.liveWorkers.delete(worker)) {
      return;
    }
    this.totalWorkers = Math.max(0, this.liveWorkers.size);
    const idx = this.idleWorkers.indexOf(worker);
    if (idx !== -1) this.idleWorkers.splice(idx, 1);
    for (const [id, entry] of this.inFlight.entries()) {
      if (entry.worker === worker) {
        clearTimeout(entry.timer);
        this.inFlight.delete(id);
        this.activeCount = Math.max(0, this.activeCount - 1);
        entry.reject(err);
      }
    }
    this.pumpQueue();
  }

  private releaseWorker(worker: Worker): void {
    this.activeCount = Math.max(0, this.activeCount - 1);
    if (this.shuttingDown) {
      this.liveWorkers.delete(worker);
      this.totalWorkers = this.liveWorkers.size;
      void worker.terminate();
      return;
    }
    if (!this.liveWorkers.has(worker)) {
      return;
    }
    worker.unref();
    this.idleWorkers.push(worker);
    this.pumpQueue();
  }

  private dispatchJob(worker: Worker, job: PendingJob): void {
    this.activeCount += 1;
    worker.ref();
    const timer = setTimeout(() => {
      const entry = this.inFlight.get(job.id);
      if (!entry) return;
      this.drainFailedWorker(worker, new Error('CAS PDF parsing timed out.'));
      void worker.terminate();
    }, CAS_WORKER_TIMEOUT_MS);
    timer.unref?.();

    this.inFlight.set(job.id, {
      worker,
      timer,
      resolve: job.resolve,
      reject: job.reject,
    });

    worker.postMessage(
      { id: job.id, pdfBytes: job.pdfCopy, password: job.password },
      [job.pdfCopy.buffer]
    );
  }

  private pumpQueue(): void {
    while (!this.shuttingDown && this.queue.length > 0 && this.activeCount < MAX_CAS_WORKERS) {
      const nextWorker =
        this.idleWorkers.pop() ?? (this.totalWorkers < MAX_CAS_WORKERS ? this.spawnWorker() : null);
      if (!nextWorker) return;
      const job = this.queue.shift()!;
      this.dispatchJob(nextWorker, job);
    }
  }

  public parse(buffer: Buffer, password?: string): Promise<CasParseResult> {
    if (this.shuttingDown) {
      return Promise.reject(new CasWorkerBusyError());
    }
    if (this.activeCount >= MAX_CAS_WORKERS && this.queue.length >= MAX_CAS_QUEUE) {
      return Promise.reject(new CasWorkerBusyError());
    }

    const pdfCopy = new Uint8Array(new ArrayBuffer(buffer.byteLength));
    pdfCopy.set(buffer);

    return new Promise<CasParseResult>((resolve, reject) => {
      const job: PendingJob = {
        id: this.nextJobId++,
        pdfCopy,
        password,
        resolve,
        reject,
      };
      this.queue.push(job);
      this.pumpQueue();
    });
  }

  public getStats(): { active: number; queued: number; idle: number; total: number } {
    return {
      active: this.activeCount,
      queued: this.queue.length,
      idle: this.idleWorkers.length,
      total: this.totalWorkers,
    };
  }

  public async shutdown(): Promise<void> {
    this.shuttingDown = true;
    while (this.queue.length > 0) {
      const job = this.queue.shift()!;
      job.pdfCopy.fill(0);
      job.reject(new CasWorkerBusyError());
    }
    const workers = new Set<Worker>([
      ...this.liveWorkers,
      ...this.idleWorkers,
      ...Array.from(this.inFlight.values()).map((e) => e.worker),
    ]);
    this.liveWorkers.clear();
    this.idleWorkers.length = 0;
    for (const [id, entry] of this.inFlight.entries()) {
      clearTimeout(entry.timer);
      this.inFlight.delete(id);
      entry.reject(new CasWorkerBusyError());
    }
    this.activeCount = 0;
    this.totalWorkers = 0;
    await Promise.all(Array.from(workers).map((w) => w.terminate().catch(() => undefined)));
  }
}

export const casPdfWorkerPool = new CasPdfWorkerPool();
