import { create } from "zustand";
import { assetUrl } from "../lib/assets";
import { PythonRunner, RunnerStoppedError, type RunnerPhase } from "../python/runner";
import type { RunResult } from "../python/protocol";
import { useModelStore } from "./useModelStore";

export const SCRIPT_STORAGE_KEY = "pymas-studio-script";

/** Script inicial cuando no hay uno guardado. */
export const DEFAULT_SCRIPT = `from pymas import Structure

# Escribe un modelo de pymas y pulsa Ejecutar (Ctrl+Enter).
# El visor muestra la variable \`model\` (o el único Structure del script).
model = Structure('beam')

model.add_material('concreto', E=25e6)  # kN/m2
model.add_rectangular_section('0.3x0.6', dy=0.6, dz=0.3)  # m

model.add_joint('A', x=0.0)
model.add_joint('B', x=8.0)

model.add_support('A', r_uy=True)
model.add_support('B', r_uy=True)

model.add_frame('AB', 'A', 'B', 'concreto', '0.3x0.6', bending_z=True)
model.add_distributed_load('AB', fy=-20.0)  # kN/m

model.run_analysis()
print('Reacción en A:', model.reactions['A'].fy, 'kN')
`;

export interface ScriptTemplate {
  file: string;
  label: string;
}

export type ConsoleKind = "info" | "stdout" | "stderr" | "error";

export interface ConsoleEntry {
  kind: ConsoleKind;
  text: string;
}

export interface ScriptState {
  open: boolean;
  code: string;
  /** Nombre que se muestra para el modelo resultante. */
  fileName: string;
  phase: RunnerPhase;
  phaseDetail: string | null;
  running: boolean;
  output: ConsoleEntry[];
  /** Línea del último error, para resaltarla en el editor. */
  errorLine: number | null;
  templates: ScriptTemplate[];
}

export interface ScriptActions {
  setOpen: (open: boolean) => void;
  toggleOpen: () => void;
  setCode: (code: string) => void;
  loadTemplates: () => Promise<void>;
  loadTemplate: (template: ScriptTemplate) => Promise<void>;
  loadFile: (file: File) => Promise<void>;
  run: () => Promise<void>;
  stop: () => void;
  clearOutput: () => void;
}

export type ScriptStore = ScriptState & ScriptActions;

function readStoredCode(): string | null {
  try {
    return window.localStorage.getItem(SCRIPT_STORAGE_KEY);
  } catch {
    return null;
  }
}

function storeCode(code: string): void {
  try {
    window.localStorage.setItem(SCRIPT_STORAGE_KEY, code);
  } catch {
    // localStorage puede estar bloqueado; el script sigue en memoria.
  }
}

async function wheelUrl(): Promise<string> {
  const response = await fetch(assetUrl("wheels/manifest.json"), { cache: "no-cache" });
  if (!response.ok) throw new Error(`no se encontró wheels/manifest.json (HTTP ${response.status})`);
  const manifest = (await response.json()) as { pymas?: string };
  if (!manifest.pymas) throw new Error("wheels/manifest.json no indica la rueda de pymas");
  return assetUrl(`wheels/${manifest.pymas}`);
}

let runner: PythonRunner | null = null;

/** Reemplaza el ejecutor (pruebas). */
export function setPythonRunner(next: PythonRunner | null): void {
  runner = next;
}

function getRunner(): PythonRunner {
  runner ??= new PythonRunner({
    createWorker: () =>
      new Worker(new URL("../python/pyodide.worker.ts", import.meta.url), {
        type: "module",
      }),
    wheelUrl,
    onPhase: (phase, detail) =>
      useScriptStore.setState({ phase, phaseDetail: detail ?? null }),
  });
  return runner;
}

function resultEntries(result: RunResult): ConsoleEntry[] {
  const entries: ConsoleEntry[] = [];
  if (result.stdout) entries.push({ kind: "stdout", text: result.stdout.replace(/\n$/, "") });
  if (result.stderr) entries.push({ kind: "stderr", text: result.stderr.replace(/\n$/, "") });
  for (const note of result.notes) entries.push({ kind: "info", text: note });
  return entries;
}

export const useScriptStore = create<ScriptStore>((set, get) => ({
  open: false,
  code: (typeof window !== "undefined" && readStoredCode()) || DEFAULT_SCRIPT,
  fileName: "script.py",
  phase: "idle",
  phaseDetail: null,
  running: false,
  output: [],
  errorLine: null,
  templates: [],

  setOpen: (open) => {
    set({ open });
    // Python se prepara en cuanto se abre el editor, no al primer clic.
    if (open) void getRunner().init().catch(() => undefined);
  },
  toggleOpen: () => get().setOpen(!get().open),

  setCode: (code) => {
    set({ code, errorLine: null });
    storeCode(code);
  },

  loadTemplates: async () => {
    try {
      const response = await fetch(assetUrl("scripts/manifest.json"), { cache: "no-cache" });
      if (!response.ok) return;
      const manifest = (await response.json()) as { scripts?: ScriptTemplate[] };
      set({ templates: Array.isArray(manifest.scripts) ? manifest.scripts : [] });
    } catch {
      // Sin plantillas el editor sigue funcionando.
    }
  },

  loadTemplate: async (template) => {
    try {
      const response = await fetch(assetUrl(`scripts/${template.file}`), { cache: "no-cache" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      get().setCode(await response.text());
      set({ fileName: template.file });
    } catch (error) {
      set((state) => ({
        output: [
          ...state.output,
          { kind: "error", text: `No se pudo cargar la plantilla ${template.file} (${String(error)}).` },
        ],
      }));
    }
  },

  loadFile: async (file) => {
    get().setCode(await file.text());
    set({ fileName: file.name });
    get().setOpen(true);
  },

  run: async () => {
    if (get().running) return;
    const { code, fileName } = get();
    set({
      running: true,
      errorLine: null,
      output: [{ kind: "info", text: `Ejecutando ${fileName}…` }],
    });
    try {
      const result = await getRunner().run(code);
      const entries = resultEntries(result);
      if (result.ok) {
        await useModelStore.getState().loadText(result.json, fileName, null);
        const loadError = useModelStore.getState().error;
        entries.push(
          loadError
            ? { kind: "error", text: `El visor no pudo leer el modelo: ${loadError}` }
            : { kind: "info", text: `Modelo «${result.modelName}» cargado en el visor.` },
        );
        set((state) => ({ output: [...state.output, ...entries] }));
      } else {
        entries.push({
          kind: "error",
          text: result.error.traceback || `${result.error.type}: ${result.error.message}`,
        });
        set((state) => ({ output: [...state.output, ...entries], errorLine: result.error.line }));
      }
    } catch (error) {
      const text =
        error instanceof RunnerStoppedError
          ? "Ejecución detenida."
          : error instanceof Error
            ? error.message
            : String(error);
      set((state) => ({ output: [...state.output, { kind: "error", text }] }));
    } finally {
      set({ running: false });
    }
  },

  stop: () => {
    runner?.stop();
  },

  clearOutput: () => set({ output: [], errorLine: null }),
}));
