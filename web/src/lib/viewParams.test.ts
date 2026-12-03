import { describe, expect, it } from "vitest";
import { loadFixture } from "../engine/testUtils";
import {
  defaultColorMode,
  defaultView,
  INITIAL_VIEW_DEFAULTS,
  useModelStore,
  type ModelState,
} from "../store/useModelStore";
import {
  formatSearch,
  parseViewParams,
  serializeViewParams,
  type SerializeContext,
} from "./viewParams";

const { model } = loadFixture("eiffel_tower.json");

function stateWith(patch: Partial<ModelState>): ModelState {
  const base = useModelStore.getState();
  return {
    ...base,
    model,
    upAxis: "z",
    activePatternId: model.loadPatternOrder[0] ?? null,
    activeCombinationIds: [...model.loadCombinationOrder],
    colorMode: defaultColorMode(model),
    view: defaultView(model, "z"),
    ...patch,
  };
}

function context(state: ModelState): SerializeContext {
  return {
    defaults: INITIAL_VIEW_DEFAULTS,
    modelColorMode: defaultColorMode(model),
    modelView: defaultView(model, state.upAxis),
    modelParam: "eiffel_tower.json",
    theme: "light",
  };
}

describe("viewParams", () => {
  it("una vista sin cambios solo escribe modelo, eje y tema", () => {
    const state = stateWith({});
    expect(formatSearch(serializeViewParams(state, context(state)))).toBe(
      "?model=eiffel_tower.json&up=z&theme=light",
    );
  });

  it("reproduce la vista del vídeo de la Torre Eiffel", () => {
    const state = stateWith({
      activePatternId: "wind",
      projection: "orthographic",
      heatmapMode: "none",
      renderMode: "extruded",
      deformationScale: 3,
      showLabels: true,
    });
    const search = formatSearch(serializeViewParams(state, context(state)));
    expect(search).toBe(
      "?model=eiffel_tower.json&up=z&theme=light&pattern=wind&proj=ortho&labels=1&amp=3&heat=none",
    );

    const patch = parseViewParams(search, model);
    expect(patch.resultCase).toEqual({ kind: "pattern", id: "wind" });
    expect(patch.projection).toBe("orthographic");
    expect(patch.upAxis).toBe("z");
    expect(patch.theme).toBe("light");
    expect(patch.state).toMatchObject({
      heatmapMode: "none",
      deformationScale: 3,
      showLabels: true,
    });
  });

  it("acepta el nombre del patrón sin distinguir mayúsculas", () => {
    const patch = parseViewParams("?pattern=WIND", model);
    expect(patch.resultCase).toEqual({ kind: "pattern", id: "wind" });
  });

  it("ignora valores inválidos", () => {
    const patch = parseViewParams(
      "?pattern=nada&heat=rojo&amp=abc&labels=quizas&up=w&proj=fisheye&diag=mz,zz",
      model,
    );
    expect(patch.resultCase).toBeUndefined();
    expect(patch.projection).toBeUndefined();
    expect(patch.upAxis).toBeUndefined();
    expect(patch.state).toEqual({ diagramComponents: ["mz"] });
  });

  it("conserva parámetros ajenos al visor", () => {
    const state = stateWith({ showGrid: false });
    const base = new URLSearchParams("utm_source=x&grid=1&model=otro.json");
    const search = formatSearch(serializeViewParams(state, context(state), base));
    expect(search).toBe("?utm_source=x&model=eiffel_tower.json&up=z&theme=light&grid=0");
  });
});
