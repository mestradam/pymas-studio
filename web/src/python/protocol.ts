/**
 * Mensajes entre la interfaz y el worker de Pyodide (`pyodide.worker.ts`).
 * Los campos de los resultados reflejan lo que devuelve `run_user_script`
 * en `studio_runner.py`.
 */

/** Versión de Pyodide servida desde jsDelivr. */
export const PYODIDE_VERSION = "314.0.8";
export const PYODIDE_INDEX_URL = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;

export type WorkerRequest =
  | { type: "init"; wheelUrl: string }
  | { type: "run"; id: number; code: string };

export interface PythonError {
  type: string;
  message: string;
  /** Línea del script del usuario, si se conoce. */
  line: number | null;
  traceback: string;
}

export interface RunSuccess {
  ok: true;
  json: string;
  modelName: string;
  stdout: string;
  stderr: string;
  notes: string[];
}

export interface RunFailure {
  ok: false;
  error: PythonError;
  stdout: string;
  stderr: string;
  notes: string[];
}

export type RunResult = RunSuccess | RunFailure;

export type WorkerResponse =
  | { type: "progress"; detail: string }
  | { type: "ready" }
  | { type: "init-error"; message: string }
  | { type: "result"; id: number; result: RunResult };
