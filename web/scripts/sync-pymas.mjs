#!/usr/bin/env node
/**
 * Trae de un checkout local de pymas lo que el editor de scripts necesita:
 *
 *  - la rueda de pymas (`pip wheel --no-deps`) en `web/public/wheels/`, junto
 *    con `manifest.json`, que el worker de Pyodide instala con micropip;
 *  - los scripts de ejemplo de `docs/llms_examples/` en `fixtures/scripts/`,
 *    que `sync-samples.mjs` publica como plantillas del editor. Se
 *    sobrescriben los de igual nombre y se conservan las plantillas propias
 *    de studio (p. ej. `eiffel_tower.py`).
 *
 * Ambos se versionan en git para que el build no dependa del repo hermano.
 * El checkout se busca en `PYMAS_DIR` o, por defecto, junto a este repositorio
 * (`../pymas`). Uso: `npm run pymas:sync`.
 */
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(__dirname, "..");
const repoDir = path.resolve(webDir, "..");
const pymasDir = path.resolve(process.env.PYMAS_DIR ?? path.join(repoDir, "..", "pymas"));
const wheelsDir = path.join(webDir, "public", "wheels");
const scriptsDir = path.join(repoDir, "fixtures", "scripts");
const python = process.env.PYTHON ?? "python3";

async function buildWheel() {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "pymas-wheel-"));
  try {
    const result = spawnSync(
      python,
      ["-m", "pip", "wheel", pymasDir, "--no-deps", "--quiet", "-w", tmp],
      { stdio: "inherit" },
    );
    if (result.status !== 0) {
      throw new Error(`pip wheel terminó con código ${result.status}`);
    }
    const wheel = (await readdir(tmp)).find((f) => /^pymas-.+\.whl$/.test(f));
    if (!wheel) throw new Error("pip wheel no produjo una rueda de pymas");

    await rm(wheelsDir, { recursive: true, force: true });
    await mkdir(wheelsDir, { recursive: true });
    await copyFile(path.join(tmp, wheel), path.join(wheelsDir, wheel));
    await writeFile(
      path.join(wheelsDir, "manifest.json"),
      `${JSON.stringify({ pymas: wheel }, null, 2)}\n`,
    );
    console.log(`[pymas] Rueda: web/public/wheels/${wheel}`);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

async function copyExamples() {
  const source = path.join(pymasDir, "docs", "llms_examples");
  if (!existsSync(source)) {
    console.warn(`[pymas] Aviso: no existe ${source}; las plantillas no cambian.`);
    return;
  }
  const files = (await readdir(source)).filter((f) => f.endsWith(".py"));
  await mkdir(scriptsDir, { recursive: true });
  for (const file of files) {
    await copyFile(path.join(source, file), path.join(scriptsDir, file));
  }
  console.log(`[pymas] ${files.length} plantillas en fixtures/scripts/`);
}

async function main() {
  if (!existsSync(path.join(pymasDir, "pyproject.toml"))) {
    console.warn(
      `[pymas] Aviso: no se encontró pymas en ${pymasDir} (usa PYMAS_DIR). ` +
        "Se conservan la rueda y las plantillas actuales.",
    );
    return;
  }
  await buildWheel();
  await copyExamples();
}

main().catch((error) => {
  console.error(`[pymas] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
