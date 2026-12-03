/**
 * Worker que ejecuta scripts de pymas con Pyodide, fuera del hilo de la
 * interfaz. Pyodide se descarga de jsDelivr la primera vez; la rueda de pymas
 * viene de `public/wheels/` y el código de pegamento de `studio_runner.py`.
 */
import runnerSource from "./studio_runner.py?raw";
import {
  PYODIDE_INDEX_URL,
  type PythonError,
  type RunResult,
  type WorkerRequest,
  type WorkerResponse,
} from "./protocol";

/** Lo poco de la API de Pyodide que usa este worker. */
interface PyProxy {
  toJs(options: { dict_converter: typeof Object.fromEntries }): unknown;
  destroy(): void;
}
interface Pyodide {
  loadPackage(names: string[], options?: { messageCallback?: (msg: string) => void }): Promise<void>;
  loadPackagesFromImports(code: string): Promise<void>;
  runPython(code: string): unknown;
  runPythonAsync(code: string): Promise<unknown>;
  globals: { get(name: string): (...args: unknown[]) => PyProxy };
}
type LoadPyodide = (options: { indexURL: string }) => Promise<Pyodide>;

const ctx = self as unknown as {
  postMessage(message: WorkerResponse): void;
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
};

let pyodide: Pyodide | null = null;

function post(message: WorkerResponse): void {
  ctx.postMessage(message);
}

async function init(wheelUrl: string): Promise<void> {
  post({ type: "progress", detail: "Descargando Python…" });
  const module = (await import(/* @vite-ignore */ `${PYODIDE_INDEX_URL}pyodide.mjs`)) as {
    loadPyodide: LoadPyodide;
  };
  const py = await module.loadPyodide({ indexURL: PYODIDE_INDEX_URL });

  post({ type: "progress", detail: "Cargando NumPy y SciPy…" });
  await py.loadPackage(["numpy", "scipy", "micropip"]);

  post({ type: "progress", detail: "Instalando pymas…" });
  await py.runPythonAsync(
    [
      "import os, micropip",
      "os.environ['MPLBACKEND'] = 'Agg'",
      `await micropip.install(${JSON.stringify(wheelUrl)}, deps=False)`,
    ].join("\n"),
  );
  py.runPython(runnerSource);
  pyodide = py;
}

async function run(code: string): Promise<RunResult> {
  if (!pyodide) throw new Error("Pyodide no está listo.");
  // Si el script importa paquetes de Pyodide (p. ej. matplotlib), se cargan.
  await pyodide.loadPackagesFromImports(code);
  const proxy = pyodide.globals.get("run_user_script")(code);
  try {
    const raw = proxy.toJs({ dict_converter: Object.fromEntries }) as Record<string, unknown>;
    const base = {
      stdout: String(raw.stdout ?? ""),
      stderr: String(raw.stderr ?? ""),
      notes: (raw.notes as string[] | undefined) ?? [],
    };
    if (raw.ok) {
      return { ok: true, json: String(raw.json), modelName: String(raw.model_name), ...base };
    }
    // None llega como undefined.
    const error = raw.error as PythonError;
    return { ok: false, error: { ...error, line: error.line ?? null }, ...base };
  } finally {
    proxy.destroy();
  }
}

let initializing: Promise<void> | null = null;

ctx.onmessage = (event) => {
  const message = event.data;
  if (message.type === "init") {
    initializing ??= init(message.wheelUrl);
    initializing.then(
      () => post({ type: "ready" }),
      (error: unknown) => {
        initializing = null;
        post({ type: "init-error", message: error instanceof Error ? error.message : String(error) });
      },
    );
    return;
  }
  if (message.type === "run") {
    run(message.code).then(
      (result) => post({ type: "result", id: message.id, result }),
      (error: unknown) =>
        post({
          type: "result",
          id: message.id,
          result: {
            ok: false,
            error: {
              type: "Error",
              message: error instanceof Error ? error.message : String(error),
              line: null,
              traceback: "",
            },
            stdout: "",
            stderr: "",
            notes: [],
          },
        }),
    );
  }
};
