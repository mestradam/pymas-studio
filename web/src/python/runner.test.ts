import { describe, expect, it, vi } from "vitest";
import { PythonRunner, RunnerStoppedError, type RunnerPhase, type WorkerLike } from "./runner";
import type { RunResult, WorkerRequest, WorkerResponse } from "./protocol";

/** Worker simulado: guarda lo enviado y permite responder a mano. */
class FakeWorker implements WorkerLike {
  sent: WorkerRequest[] = [];
  terminated = false;
  onmessage: ((event: MessageEvent<WorkerResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;

  postMessage(message: WorkerRequest): void {
    this.sent.push(message);
  }
  terminate(): void {
    this.terminated = true;
  }
  reply(message: WorkerResponse): void {
    this.onmessage?.({ data: message } as MessageEvent<WorkerResponse>);
  }
}

const OK: RunResult = {
  ok: true,
  json: "{}",
  modelName: "model",
  stdout: "",
  stderr: "",
  notes: [],
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup() {
  const workers: FakeWorker[] = [];
  const phases: RunnerPhase[] = [];
  const runner = new PythonRunner({
    createWorker: () => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker;
    },
    wheelUrl: async () => "https://example.test/pymas.whl",
    onPhase: (phase) => phases.push(phase),
  });
  return { runner, workers, phases };
}

describe("PythonRunner", () => {
  it("inicializa una sola vez y envía la URL de la rueda", async () => {
    const { runner, workers } = setup();
    const a = runner.init();
    const b = runner.init();
    expect(a).toBe(b);
    await flush();
    expect(workers).toHaveLength(1);
    expect(workers[0]!.sent).toEqual([
      { type: "init", wheelUrl: "https://example.test/pymas.whl" },
    ]);
    workers[0]!.reply({ type: "ready" });
    await expect(a).resolves.toBeUndefined();
  });

  it("empareja cada ejecución con su resultado", async () => {
    const { runner, workers, phases } = setup();
    const result = runner.run("print(1)");
    await flush();
    const worker = workers[0]!;
    worker.reply({ type: "ready" });
    await flush();
    const request = worker.sent[1];
    expect(request).toMatchObject({ type: "run", code: "print(1)" });
    worker.reply({ type: "result", id: (request as { id: number }).id, result: OK });
    await expect(result).resolves.toEqual(OK);
    expect(phases).toEqual(["loading", "ready", "running", "ready"]);
  });

  it("stop termina el worker, rechaza lo pendiente y el siguiente uso crea otro", async () => {
    const { runner, workers } = setup();
    const result = runner.run("while True: pass");
    await flush();
    workers[0]!.reply({ type: "ready" });
    await flush();
    runner.stop();
    await expect(result).rejects.toBeInstanceOf(RunnerStoppedError);
    expect(workers[0]!.terminated).toBe(true);

    void runner.init();
    expect(workers).toHaveLength(2);
  });

  it("un fallo de inicialización rechaza y permite reintentar", async () => {
    const { runner, workers, phases } = setup();
    const ready = runner.init();
    await flush();
    workers[0]!.reply({ type: "init-error", message: "sin red" });
    await expect(ready).rejects.toThrow("sin red");
    expect(phases.at(-1)).toBe("error");
    void runner.init();
    expect(workers).toHaveLength(2);
  });

  it("un fallo al leer la rueda también se informa", async () => {
    const phases: RunnerPhase[] = [];
    const runner = new PythonRunner({
      createWorker: () => new FakeWorker(),
      wheelUrl: vi.fn().mockRejectedValue(new Error("sin manifiesto")),
      onPhase: (phase) => phases.push(phase),
    });
    await expect(runner.init()).rejects.toThrow("sin manifiesto");
    expect(phases.at(-1)).toBe("error");
  });
});
