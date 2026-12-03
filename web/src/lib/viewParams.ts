import type { PymasModel } from "../types/pymas";
import type { HeatmapMode } from "../engine/heatmap";
import type { ColorMode } from "../engine/colors";
import { FORCE_COMPONENTS, type ForceComponent } from "../engine/diagrams";
import { isUpAxis, type UpAxis } from "../engine/upAxis";
import type {
  LoadArrowMode,
  ModelState,
  ProjectionMode,
  RenderMode,
  ViewPreset,
} from "../store/useModelStore";
import type { Theme } from "../store/useThemeStore";

/**
 * Estado de la vista que se puede compartir por URL.
 *
 * La URL se lee una sola vez al arrancar (después de cargar el modelo) y luego
 * se reescribe con `history.replaceState` cada vez que cambia la interfaz, de
 * modo que copiar la barra de direcciones reproduce la misma vista.
 *
 * Parámetros (todos opcionales):
 *   model    ejemplo (`eiffel_tower.json`) o URL del JSON
 *   up       x | y | z                      eje vertical
 *   theme    light | dark
 *   pattern  id o nombre del patrón         (caso = patrón)
 *   combo    id o nombre de la combinación  (caso = combinación)
 *   env      max | min                      (caso = envolvente)
 *   envset   ids separados por coma         combinaciones de la envolvente
 *   proj     ortho | persp
 *   view     iso | plan | front | side
 *   def      0 | 1                          mostrar deformada
 *   amp      número                         multiplicador de amplificación
 *   ghost    0 | 1                          estructura fantasma
 *   anim     0 | 1                          animación armónica
 *   heat     none | magnitude | ux | uy | uz | drift
 *   render   wire | extruded                línea / secciones extruidas
 *   diagrams 0 | 1                          diagramas de esfuerzos
 *   diag     fx,fy,fz,mx,my,mz              componentes de los diagramas
 *   dscale   número                         escala de los diagramas
 *   dlabels  0 | 1                          etiquetas de los diagramas
 *   reactions, labels, nodes, supports, releases, loads, grid   0 | 1
 *   color    material | section | uniform
 *   opacity  número (0.15–1)
 *   sscale   número                         escala de secciones
 *   lscale   número                         escala de cargas
 *   arrows   tip | origin                   dirección de flechas de carga
 */

type BooleanKey =
  | "showDeformed"
  | "showGhost"
  | "animateDeformation"
  | "showForceDiagrams"
  | "showDiagramLabels"
  | "showReactions"
  | "showLabels"
  | "showNodes"
  | "showSupports"
  | "showReleases"
  | "showLoads"
  | "showGrid";

type NumberKey =
  | "deformationScale"
  | "diagramScale"
  | "opacity"
  | "sectionScale"
  | "loadScale";

const BOOLEAN_PARAMS: ReadonlyArray<readonly [string, BooleanKey]> = [
  ["def", "showDeformed"],
  ["ghost", "showGhost"],
  ["anim", "animateDeformation"],
  ["diagrams", "showForceDiagrams"],
  ["dlabels", "showDiagramLabels"],
  ["reactions", "showReactions"],
  ["labels", "showLabels"],
  ["nodes", "showNodes"],
  ["supports", "showSupports"],
  ["releases", "showReleases"],
  ["loads", "showLoads"],
  ["grid", "showGrid"],
];

const NUMBER_PARAMS: ReadonlyArray<readonly [string, NumberKey]> = [
  ["amp", "deformationScale"],
  ["dscale", "diagramScale"],
  ["opacity", "opacity"],
  ["sscale", "sectionScale"],
  ["lscale", "loadScale"],
];

const HEATMAP_MODES: readonly HeatmapMode[] = [
  "none",
  "magnitude",
  "ux",
  "uy",
  "uz",
  "drift",
];
const COLOR_MODES: readonly ColorMode[] = ["material", "section", "uniform"];
const RENDER_MODES: readonly RenderMode[] = ["wire", "extruded"];
const VIEW_PRESETS: readonly ViewPreset[] = ["iso", "plan", "front", "side"];
const ARROW_MODES: readonly LoadArrowMode[] = ["tip", "origin"];

const PROJECTION_PARAM: Record<ProjectionMode, string> = {
  perspective: "persp",
  orthographic: "ortho",
};

/** Valores por defecto independientes del modelo (deben coincidir con el store). */
export interface ViewDefaults {
  booleans: Record<BooleanKey, boolean>;
  numbers: Record<NumberKey, number>;
  heatmapMode: HeatmapMode;
  renderMode: RenderMode;
  loadArrowMode: LoadArrowMode;
  projection: ProjectionMode;
  diagramComponents: readonly ForceComponent[];
}

/** Parámetros reconocidos; cualquier otro se conserva tal cual en la URL. */
export const VIEW_PARAM_KEYS: readonly string[] = [
  "model",
  "up",
  "theme",
  "pattern",
  "combo",
  "env",
  "envset",
  "proj",
  "view",
  "heat",
  "render",
  "diag",
  "color",
  "arrows",
  ...BOOLEAN_PARAMS.map(([param]) => param),
  ...NUMBER_PARAMS.map(([param]) => param),
];

function oneOf<T extends string>(
  value: string | null,
  options: readonly T[],
): T | undefined {
  const normalized = value?.trim().toLowerCase();
  return options.find((option) => option === normalized);
}

function parseBoolean(value: string | null): boolean | undefined {
  const normalized = value?.trim().toLowerCase();
  if (normalized === undefined) return undefined;
  if (["1", "true", "on", "si", "sí", "yes"].includes(normalized)) return true;
  if (["0", "false", "off", "no"].includes(normalized)) return false;
  return undefined;
}

function parseNumber(value: string | null): number | undefined {
  if (value === null || value.trim() === "") return undefined;
  const parsed = Number(value.replace(",", "."));
  return Number.isFinite(parsed) ? parsed : undefined;
}

function formatNumber(value: number): string {
  return String(Number(value.toPrecision(4)));
}

/** Busca un id por id exacto o, si no existe, por nombre (sin distinguir mayúsculas). */
function findId(
  value: string | null,
  entries: Record<string, { name?: string }>,
): string | undefined {
  const wanted = value?.trim();
  if (!wanted) return undefined;
  if (entries[wanted]) return wanted;
  const lower = wanted.toLowerCase();
  return Object.keys(entries).find(
    (id) =>
      id.toLowerCase() === lower || entries[id]?.name?.trim().toLowerCase() === lower,
  );
}

/** Ajustes de vista leídos de la URL, listos para aplicar sobre un modelo cargado. */
export interface ViewParamPatch {
  state: Partial<ModelState>;
  /** Caso de resultados a activar después de cargar el modelo. */
  resultCase?:
    | { kind: "pattern"; id: string }
    | { kind: "combination"; id: string }
    | { kind: "envelope"; mode: "env_max" | "env_min"; ids?: string[] };
  projection?: ProjectionMode;
  view?: ViewPreset;
  upAxis?: UpAxis;
  theme?: Theme;
}

/** Interpreta los parámetros de vista. Los valores inválidos se ignoran. */
export function parseViewParams(
  search: string | URLSearchParams,
  model: PymasModel | null,
): ViewParamPatch {
  const params = typeof search === "string" ? new URLSearchParams(search) : search;
  const state: Partial<ModelState> = {};
  const patch: ViewParamPatch = { state };

  for (const [param, key] of BOOLEAN_PARAMS) {
    const value = parseBoolean(params.get(param));
    if (value !== undefined) state[key] = value;
  }
  for (const [param, key] of NUMBER_PARAMS) {
    const value = parseNumber(params.get(param));
    if (value !== undefined) state[key] = value;
  }

  const heat = oneOf(params.get("heat"), HEATMAP_MODES);
  if (heat) state.heatmapMode = heat;
  const render = oneOf(params.get("render"), RENDER_MODES);
  if (render) state.renderMode = render;
  const color = oneOf(params.get("color"), COLOR_MODES);
  if (color) state.colorMode = color;
  const arrows = oneOf(params.get("arrows"), ARROW_MODES);
  if (arrows) state.loadArrowMode = arrows;

  const diag = params.get("diag");
  if (diag !== null) {
    const components = diag
      .split(",")
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry): entry is ForceComponent =>
        (FORCE_COMPONENTS as readonly string[]).includes(entry),
      );
    state.diagramComponents = [...new Set(components)];
  }

  const proj = params.get("proj")?.trim().toLowerCase();
  if (proj === "ortho" || proj === "orthographic") patch.projection = "orthographic";
  if (proj === "persp" || proj === "perspective") patch.projection = "perspective";

  const view = oneOf(params.get("view"), VIEW_PRESETS);
  if (view) patch.view = view;

  const up = params.get("up")?.trim().toLowerCase();
  if (isUpAxis(up)) patch.upAxis = up;

  const theme = oneOf(params.get("theme"), ["light", "dark"] as const);
  if (theme) patch.theme = theme;

  if (model) {
    const env = oneOf(params.get("env"), ["max", "min"] as const);
    const combo = findId(params.get("combo"), model.loadCombinations);
    const pattern = findId(params.get("pattern"), model.loadPatterns);
    if (env) {
      const envset = params.get("envset");
      const ids = envset
        ?.split(",")
        .map((entry) => findId(entry, model.loadCombinations))
        .filter((id): id is string => Boolean(id));
      patch.resultCase = {
        kind: "envelope",
        mode: env === "max" ? "env_max" : "env_min",
        ...(ids ? { ids } : {}),
      };
    } else if (combo) {
      patch.resultCase = { kind: "combination", id: combo };
    } else if (pattern) {
      patch.resultCase = { kind: "pattern", id: pattern };
    }
  }

  return patch;
}

export interface SerializeContext {
  defaults: ViewDefaults;
  /** Modo de color y vista por defecto del modelo actual. */
  modelColorMode: ColorMode | null;
  modelView: ViewPreset | null;
  /** Valor de `model=` que reproduce el modelo actual, o null si no es compartible. */
  modelParam: string | null;
  theme: Theme;
}

/**
 * Escribe la vista actual como parámetros de URL. Solo se incluyen los valores
 * que difieren de los predeterminados, salvo `up` y `theme`, que siempre se
 * escriben porque sus predeterminados dependen del navegador de cada persona.
 */
export function serializeViewParams(
  state: ModelState,
  context: SerializeContext,
  base?: URLSearchParams,
): URLSearchParams {
  const params = new URLSearchParams();
  // Conserva parámetros ajenos al visor (p. ej. de analítica) en su orden.
  base?.forEach((value, key) => {
    if (!VIEW_PARAM_KEYS.includes(key)) params.append(key, value);
  });

  const { defaults, modelParam } = context;
  if (modelParam) params.set("model", modelParam);
  params.set("up", state.upAxis);
  params.set("theme", context.theme);

  const model = state.model;
  if (model) {
    const firstPattern = model.loadPatternOrder[0] ?? model.resultOrder[0] ?? null;
    if (state.resultMode === "pattern") {
      if (state.activePatternId && state.activePatternId !== firstPattern) {
        params.set("pattern", state.activePatternId);
      }
    } else if (state.resultMode === "combination") {
      if (state.activeCombinationId) params.set("combo", state.activeCombinationId);
    } else {
      params.set("env", state.resultMode === "env_max" ? "max" : "min");
      const all = model.loadCombinationOrder;
      const active = state.activeCombinationIds;
      const isAll =
        active.length === all.length && all.every((id) => active.includes(id));
      if (!isAll) params.set("envset", active.join(","));
    }
  }

  if (state.projection !== defaults.projection) {
    params.set("proj", PROJECTION_PARAM[state.projection]);
  }
  if (context.modelView && state.view !== context.modelView) {
    params.set("view", state.view);
  }

  for (const [param, key] of BOOLEAN_PARAMS) {
    if (state[key] !== defaults.booleans[key]) params.set(param, state[key] ? "1" : "0");
  }
  for (const [param, key] of NUMBER_PARAMS) {
    if (Math.abs(state[key] - defaults.numbers[key]) > 1e-9) {
      params.set(param, formatNumber(state[key]));
    }
  }

  if (state.heatmapMode !== defaults.heatmapMode) params.set("heat", state.heatmapMode);
  if (state.renderMode !== defaults.renderMode) params.set("render", state.renderMode);
  if (context.modelColorMode && state.colorMode !== context.modelColorMode) {
    params.set("color", state.colorMode);
  }
  if (state.loadArrowMode !== defaults.loadArrowMode) {
    params.set("arrows", state.loadArrowMode);
  }

  const sameComponents =
    state.diagramComponents.length === defaults.diagramComponents.length &&
    defaults.diagramComponents.every((c) => state.diagramComponents.includes(c));
  if (!sameComponents) params.set("diag", state.diagramComponents.join(","));

  return params;
}

/** `URLSearchParams.toString()` codifica `,` como `%2C`; se deja legible. */
export function formatSearch(params: URLSearchParams): string {
  const text = params.toString().replace(/%2C/gi, ",");
  return text ? `?${text}` : "";
}
