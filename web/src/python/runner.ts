/**
 * Cliente del worker de Pyodide: lo crea al primer uso, lo inicializa una
 * sola vez y empareja cada ejecución con su resultado. `stop()` termina el
 * worker (la única forma de cortar un bucle infinito) y el siguiente uso crea
 * uno nuevo.
 */
import type { RunResult, WorkerRequest, WorkerResponse } from "./protocol";

/** Lo que el cliente necesita de un `Worker`; permite simularlo en pruebas. */
export interface WorkerLike {
  postMessage(message: WorkerRequest): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<WorkerResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
}

export type RunnerPhase = "idle" | "loading" | "ready" | "running" | "error";

export interface RunnerOptions {
  createWorker: () => WorkerLike;
  /** URL absoluta de la rueda de pymas. */
  wheelUrl: () => Promise<string>;
  onPhase?: (phase: RunnerPhase, detail?: string) => void;
}

export class RunnerStoppedError extends Error {
  constructor() {
    super("Ejecución detenida.");
    this.name = "RunnerStoppedError";
  }
}

interface Pending {
  resolve: (result: RunResult) => void;
  reject: (error: Error) => void;
}

export class PythonRunner {
  private worker: WorkerLike | null = null;
  private ready: Promise<void> | null = null;
  private readyCallbacks: { resolve: () => void; reject: (error: Error) => void } | null = null;
  private pending = new Map<number, Pending>();
  private nextId = 1;

  constructor(private readonly options: RunnerOptions) {}

  private phase(phase: RunnerPhase, detail?: string): void {
    this.options.onPhase?.(phase, detail);
  }

  /** Crea e inicializa el worker si hace falta. Es idempotente. */
  init(): Promise<void> {
    if (this.ready) return this.ready;
    this.phase("loading", "Preparando Python…");
    const worker = this.options.createWorker();
    this.worker = worker;
    worker.onmessage = (event) => this.handle(event.data);
    worker.onerror = (event) => this.fail(new Error(event.message || "Error en el worker de Python."));

    this.ready = new Promise<void>((resolve, reject) => {
      this.readyCallbacks = { resolve, reject };
    });
    // Evita un rechazo no manejado si nadie espera la promesa.
    this.ready.catch(() => undefined);

    void this.options.wheelUrl().then(
      (wheelUrl) => {
        if (this.worker === worker) worker.postMessage({ type: "init", wheelUrl });
      },
      (error: unknown) => this.fail(error instanceof Error ? error : new Error(String(error))),
    );
    return this.ready;
  }

  /** Ejecuta un script; inicializa el worker la primera vez. */
  async run(code: string): Promise<RunResult> {
    await this.init();
    const worker = this.worker;
    if (!worker) throw new RunnerStoppedError();
    const id = this.nextId++;
    this.phase("running");
    return new Promise<RunResult>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ type: "run", id, code });
    });
  }

  /** Termina el worker y rechaza lo pendiente; el próximo uso empieza de cero. */
  stop(): void {
    if (!this.worker) return;
    this.reset(new RunnerStoppedError());
    this.phase("idle");
  }

  private handle(message: WorkerResponse): void {
    switch (message.type) {
      case "progress":
        this.phase("loading", message.detail);
        break;
      case "ready":
        this.readyCallbacks?.resolve();
        this.readyCallbacks = null;
        this.phase("ready");
        break;
      case "init-error":
        this.fail(new Error(`No se pudo preparar Python: ${message.message}`));
        break;
      case "result": {
        const pending = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (this.pending.size === 0) this.phase("ready");
        pending?.resolve(message.result);
        break;
      }
    }
  }

  private fail(error: Error): void {
    this.reset(error);
    this.phase("error", error.message);
  }

  private reset(error: Error): void {
    this.worker?.terminate();
    this.worker = null;
    this.ready = null;
    this.readyCallbacks?.reject(error);
    this.readyCallbacks = null;
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }
}
