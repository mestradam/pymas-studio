import {
  defaultColorMode,
  defaultView,
  INITIAL_VIEW_DEFAULTS,
  useModelStore,
  type ModelState,
} from "./useModelStore";
import { applyTheme, useThemeStore } from "./useThemeStore";
import {
  formatSearch,
  parseViewParams,
  serializeViewParams,
} from "../lib/viewParams";

/**
 * Aplica los parámetros de vista de la URL (`pattern`, `proj`, `heat`, …) sobre
 * el modelo ya cargado. Se llama una sola vez al arrancar.
 */
export function applyUrlViewParams(search: string = window.location.search): void {
  const store = useModelStore.getState();
  const patch = parseViewParams(search, store.model);

  if (Object.keys(patch.state).length > 0) {
    const state = { ...patch.state };
    // Los mismos límites que aplican los setters del store.
    if (state.deformationScale !== undefined) {
      state.deformationScale = clamp(state.deformationScale, 0.05, 10);
    }
    if (state.diagramScale !== undefined) {
      state.diagramScale = clamp(state.diagramScale, 0.05, 10);
    }
    if (state.opacity !== undefined) state.opacity = clamp(state.opacity, 0.15, 1);
    if (state.sectionScale !== undefined) {
      state.sectionScale = clamp(state.sectionScale, 0.25, 8);
    }
    if (state.loadScale !== undefined) state.loadScale = clamp(state.loadScale, 0.25, 5);
    useModelStore.setState(state);
  }

  const resultCase = patch.resultCase;
  if (resultCase?.kind === "pattern") store.setActivePattern(resultCase.id);
  if (resultCase?.kind === "combination") store.setActiveCombination(resultCase.id);
  if (resultCase?.kind === "envelope") {
    if (resultCase.ids) store.setActiveCombinations(resultCase.ids);
    useModelStore.getState().setResultMode(resultCase.mode);
  }

  // `proj` ya se leyó al crear el store (`initialProjection`): así el lienzo
  // se monta directamente con esa cámara en lugar de remontarse al arrancar.
  if (patch.view) store.setView(patch.view);

  // El tema de un enlace compartido no sobrescribe la preferencia guardada.
  if (patch.theme && patch.theme !== useThemeStore.getState().theme) {
    applyTheme(patch.theme);
    useThemeStore.setState({ theme: patch.theme });
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Valor de `model=` que vuelve a cargar el modelo actual, si es compartible. */
function modelParamFor(
  state: ModelState,
  bootParam: string | null,
  bootUrl: string | null,
): string | null {
  if (!state.model) return bootParam;
  if (state.sourceFile && state.samples.some((s) => s.file === state.sourceFile)) {
    return state.sourceFile;
  }
  if (!state.sourceUrl) return null; // Archivo local: no se puede enlazar.
  if (bootParam && state.sourceUrl === bootUrl) return bootParam;

  // URL del mismo sitio: se acorta a una ruta relativa al documento.
  const baseDir = new URL("./", document.baseURI).toString();
  if (state.sourceUrl.startsWith(baseDir)) {
    const relative = state.sourceUrl.slice(baseDir.length);
    return relative.includes("/") ? relative : `./${relative}`;
  }
  return state.sourceUrl;
}

/**
 * Mantiene la barra de direcciones sincronizada con la vista: cada cambio de la
 * interfaz reescribe la URL con `history.replaceState` (sin crear entradas en
 * el historial). Devuelve la función para cancelar la suscripción.
 */
export function startUrlSync(
  bootParam: string | null,
  bootUrl: string | null,
): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;

  const write = () => {
    timer = null;
    const state = useModelStore.getState();
    const current = new URLSearchParams(window.location.search);
    const params = serializeViewParams(
      state,
      {
        defaults: INITIAL_VIEW_DEFAULTS,
        modelColorMode: state.model ? defaultColorMode(state.model) : null,
        modelView: state.model ? defaultView(state.model, state.upAxis) : null,
        modelParam: modelParamFor(state, bootParam, bootUrl),
        theme: useThemeStore.getState().theme,
      },
      current,
    );
    const search = formatSearch(params);
    if (search !== window.location.search) {
      const { pathname, hash } = window.location;
      window.history.replaceState(window.history.state, "", `${pathname}${search}${hash}`);
    }
  };

  // Los deslizadores disparan muchos cambios seguidos; se agrupan.
  const schedule = () => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(write, 200);
  };

  const unsubscribeModel = useModelStore.subscribe(schedule);
  const unsubscribeTheme = useThemeStore.subscribe(schedule);
  write();

  return () => {
    if (timer !== null) clearTimeout(timer);
    unsubscribeModel();
    unsubscribeTheme();
  };
}
