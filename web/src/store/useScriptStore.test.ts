import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { PythonRunner } from "../python/runner";
import type { RunResult } from "../python/protocol";
import { setPythonRunner, useScriptStore } from "./useScriptStore";
import { useModelStore } from "./useModelStore";

const FIXTURE = readFileSync(
  path.resolve(__dirname, "../../../fixtures/simple_beam.json"),
  "utf8",
);

/** Ejecutor que devuelve resultados fijos sin worker. */
function fakeRunner(result: RunResult | Error): PythonRunner {
  const runner = Object.create(PythonRunner.prototype) as PythonRunner;
  runner.run = async () => {
    if (result instanceof Error) throw result;
    return result;
  };
  runner.init = async () => undefined;
  runner.stop = () => undefined;
  return runner;
}

describe("useScriptStore", () => {
  beforeEach(() => {
    useScriptStore.setState({ output: [], errorLine: null, running: false, fileName: "viga.py" });
  });

  it("carga el modelo en el visor cuando el script termina bien", async () => {
    setPythonRunner(
      fakeRunner({
        ok: true,
        json: FIXTURE,
        modelName: "model",
        stdout: "hola\n",
        stderr: "",
        notes: ["nota"],
      }),
    );
    await useScriptStore.getState().run();

    const model = useModelStore.getState();
    expect(model.error).toBeNull();
    expect(model.model).not.toBeNull();
    expect(model.sourceLabel).toBe("viga.py");

    const output = useScriptStore.getState().output;
    expect(output.map((entry) => entry.kind)).toEqual(["info", "stdout", "info", "info"]);
    expect(output[1]!.text).toBe("hola");
    expect(useScriptStore.getState().running).toBe(false);
  });

  it("muestra el error y la línea cuando el script falla", async () => {
    setPythonRunner(
      fakeRunner({
        ok: false,
        error: { type: "NameError", message: "x", line: 3, traceback: "Traceback…" },
        stdout: "",
        stderr: "",
        notes: [],
      }),
    );
    await useScriptStore.getState().run();
    const state = useScriptStore.getState();
    expect(state.errorLine).toBe(3);
    expect(state.output.at(-1)).toEqual({ kind: "error", text: "Traceback…" });
  });

  it("informa si el ejecutor falla", async () => {
    setPythonRunner(fakeRunner(new Error("No se pudo preparar Python: sin red")));
    await useScriptStore.getState().run();
    expect(useScriptStore.getState().output.at(-1)).toEqual({
      kind: "error",
      text: "No se pudo preparar Python: sin red",
    });
  });

  it("editar el código borra la línea de error", () => {
    useScriptStore.setState({ errorLine: 4 });
    useScriptStore.getState().setCode("x = 1\n");
    expect(useScriptStore.getState().errorLine).toBeNull();
    expect(useScriptStore.getState().code).toBe("x = 1\n");
  });
});
