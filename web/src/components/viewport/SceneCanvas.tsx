import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { Canvas, useThree } from "@react-three/fiber";
import { GizmoHelper, GizmoViewport, OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import {
  useModelStore,
  type RenderMode,
  type ViewPreset,
} from "../../store/useModelStore";
import { useThemeStore } from "../../store/useThemeStore";
import {
  modelBounds,
  nodeBounds,
  niceGridSize,
  type ModelBounds,
  type Vec3,
} from "../../engine/geometry";
import type { PatternResultData, PymasModel } from "../../types/pymas";
import { comparisonFrameColorMap } from "../../engine/comparison";
import FrameMesh from "./FrameMesh";
import NodeMarkers from "./NodeMarkers";
import ReleaseMarkers from "./ReleaseMarkers";
import LoadVectors from "./LoadVectors";
import type { LoadFactors } from "../../engine/loads";
import DeformedStructure from "./DeformedStructure";
import ForceDiagrams3D from "./ForceDiagrams3D";
import ReactionVectors from "./ReactionVectors";
import SelectionTargets from "./SelectionTargets";
import SelectionHighlight from "./SelectionHighlight";
import ChartCursorMarker from "./ChartCursorMarker";
import { registerCapture, type CaptureBackground } from "./captureRegistry";
import { applyCapturePalette } from "./capturePalette";
import { drawHtmlOverlays } from "./captureOverlays";
import { modelToView, viewAxisNames, type UpAxis } from "../../engine/upAxis";
import { upAxisQuaternion } from "./threeUtils";
import { useVisibleModel } from "./useVisibleModel";
import { boxCorners, fitCameraToPoints } from "../../engine/cameraFit";

/** Grupo con todo lo dibujado del modelo; es lo que encuadra la cámara. */
const FIT_CONTENT_NAME = "fit-content";

/** Máximo de vértices muestreados por objeto al encuadrar. */
const FIT_SAMPLES_PER_OBJECT = 60_000;

/**
 * Puntos (en coordenadas de mundo) de lo que realmente se dibuja bajo `root`:
 * vértices de mallas y líneas (muestreados si son muchos) y esquinas de cada
 * instancia. Omite objetos ocultos y materiales invisibles (los volúmenes de
 * selección de `SelectionTargets`). Encuadrar con los vértices, y no con las 8
 * esquinas de la caja envolvente, evita dejar aire en vistas oblicuas.
 */
function visibleContentPoints(root: THREE.Object3D): Vec3[] {
  const points: Vec3[] = [];
  const vertex = new THREE.Vector3();
  const corner = new THREE.Vector3();
  const instanceMatrix = new THREE.Matrix4();
  const world = new THREE.Matrix4();
  root.updateWorldMatrix(true, true);

  const pushVertex = () => {
    if (Number.isFinite(vertex.x) && Number.isFinite(vertex.y) && Number.isFinite(vertex.z)) {
      points.push([vertex.x, vertex.y, vertex.z]);
    }
  };
  const sampleAttribute = (
    attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined,
    matrix: THREE.Matrix4,
  ) => {
    if (!attribute) return;
    const step = Math.max(1, Math.ceil(attribute.count / FIT_SAMPLES_PER_OBJECT));
    for (let index = 0; index < attribute.count; index += step) {
      vertex.fromBufferAttribute(attribute, index).applyMatrix4(matrix);
      pushVertex();
    }
  };

  root.traverseVisible((object) => {
    const drawable = object as THREE.Mesh;
    const geometry = drawable.geometry as THREE.BufferGeometry | undefined;
    if (!geometry) return;
    const materials = Array.isArray(drawable.material)
      ? drawable.material
      : [drawable.material];
    if (!materials.some((material) => material?.visible)) return;

    const instanced = object as THREE.InstancedMesh;
    if (instanced.isInstancedMesh) {
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      const box = geometry.boundingBox;
      if (!box) return;
      for (let index = 0; index < instanced.count; index += 1) {
        instanced.getMatrixAt(index, instanceMatrix);
        world.multiplyMatrices(object.matrixWorld, instanceMatrix);
        for (const x of [box.min.x, box.max.x]) {
          for (const y of [box.min.y, box.max.y]) {
            for (const z of [box.min.z, box.max.z]) {
              vertex.copy(corner.set(x, y, z)).applyMatrix4(world);
              pushVertex();
            }
          }
        }
      }
      return;
    }

    // `LineSegments2` guarda sus extremos en atributos de instancia.
    const start = geometry.getAttribute("instanceStart");
    if (start) {
      sampleAttribute(start, object.matrixWorld);
      sampleAttribute(geometry.getAttribute("instanceEnd"), object.matrixWorld);
      return;
    }
    sampleAttribute(geometry.getAttribute("position"), object.matrixWorld);
  });
  return points;
}

const AXIS_COLORS: Record<string, string> = {
  X: "#ef4444",
  Y: "#22c55e",
  Z: "#3b82f6",
};

/**
 * Límites del modelo expresados en la vista. La rotación es una permutación de
 * ejes, así que basta con permutar mínimos, máximos, centro y tamaño.
 */
function toViewBounds(bounds: ModelBounds, up: UpAxis): ModelBounds {
  if (up === "z") return bounds;
  return {
    min: modelToView(bounds.min, up),
    max: modelToView(bounds.max, up),
    center: modelToView(bounds.center, up),
    size: modelToView(bounds.size, up),
    diagonal: bounds.diagonal,
  };
}

const VIEW_DIRECTIONS: Record<ViewPreset, Vec3> = {
  iso: [1, -1, 0.82],
  plan: [0, 0, 1],
  front: [0, -1, 0],
  side: [1, 0, 0],
};

const CAMERA_UP: Record<ViewPreset, Vec3> = {
  iso: [0, 0, 1],
  plan: [0, 1, 0],
  front: [0, 0, 1],
  side: [0, 0, 1],
};

interface OrbitControlsLike {
  target: THREE.Vector3;
  update: () => void;
  minDistance: number;
  maxDistance: number;
}

interface CameraSyncState {
  activePane: string;
  position: THREE.Vector3;
  target: THREE.Vector3;
  up: THREE.Vector3;
  zoom: number;
  listeners: Set<() => void>;
}

function createCameraSync(): CameraSyncState {
  return {
    activePane: "a",
    position: new THREE.Vector3(1, -1, 0.82),
    target: new THREE.Vector3(),
    up: new THREE.Vector3(0, 0, 1),
    zoom: 1,
    listeners: new Set(),
  };
}

function CameraRig({
  bounds,
  view,
  fitToken,
  viewToken,
  sync,
  paneId,
}: {
  bounds: ModelBounds;
  view: ViewPreset;
  fitToken: number;
  viewToken: number;
  sync: CameraSyncState | null;
  paneId: string;
}) {
  const camera = useThree((state) => state.camera);
  const controls = useThree((state) => state.controls) as OrbitControlsLike | null;
  const scene = useThree((state) => state.scene);
  const size = useThree((state) => state.size);
  const sizeRef = useRef(size);
  sizeRef.current = size;
  // El lienzo ortográfico recién montado mide 0 px: se espera a tener tamaño
  // para no calcular un zoom nulo (vista en blanco al abrir con `proj=ortho`).
  const hasSize = size.width > 0 && size.height > 0;
  const lastFitToken = useRef(fitToken);

  useEffect(() => {
    if (!controls || !hasSize) return;
    // El botón "Encuadrar todo" conserva la orientación actual (aunque el
    // usuario haya orbitado); una vista predefinida o un modelo nuevo usan la
    // dirección del preset.
    const keepOrientation = fitToken !== lastFitToken.current;
    lastFitToken.current = fitToken;

    const direction = keepOrientation
      ? camera.position.clone().sub(controls.target).normalize()
      : new THREE.Vector3(...VIEW_DIRECTIONS[view]).normalize();
    const up = keepOrientation
      ? camera.up.clone()
      : new THREE.Vector3(...CAMERA_UP[view]);
    if (!Number.isFinite(direction.lengthSq()) || direction.lengthSq() < 1e-12) {
      direction.set(...VIEW_DIRECTIONS[view]).normalize();
    }
    const radius = Math.max(bounds.diagonal / 2, 1e-4);
    const perspective = (camera as THREE.PerspectiveCamera).isPerspectiveCamera
      ? (camera as THREE.PerspectiveCamera)
      : null;
    const { width: viewportWidth, height } = sizeRef.current;
    // La escala de colores ocupa el borde derecho del visor: se reserva su
    // ancho a ambos lados para que el contenido centrado no quede debajo.
    const legend = document.querySelector<HTMLElement>("[data-heat-legend]");
    const reserve = legend ? legend.getBoundingClientRect().width + 20 : 0;
    const width = Math.max(viewportWidth - 2 * reserve, viewportWidth * 0.5);

    // Todo lo dibujado del modelo (barras, cargas, diagramas, deformada); si
    // aún no hay contenido se usan los límites de los nudos.
    const content = scene.getObjectByName(FIT_CONTENT_NAME);
    const contentPoints = content ? visibleContentPoints(content) : [];
    const points =
      contentPoints.length > 0
        ? contentPoints
        : boxCorners(bounds.min, bounds.max);

    const fit = fitCameraToPoints(
      points,
      [direction.x, direction.y, direction.z],
      [up.x, up.y, up.z],
      perspective
        ? {
            type: "perspective",
            fov: perspective.fov,
            aspect: width / Math.max(height, 1),
          }
        : { type: "orthographic", width, height },
    );
    if (!fit) return;

    const target = new THREE.Vector3(...fit.target);
    camera.up.copy(up);
    camera.position.set(...fit.position);

    if (perspective) {
      perspective.near = Math.max(fit.distance * 0.001, 1e-4);
      perspective.far = Math.max((fit.distance + fit.depth) * 200, 1e6);
      perspective.updateProjectionMatrix();
      controls.minDistance = radius * 0.02;
      controls.maxDistance = Math.max(radius * 80, fit.distance * 4);
    } else {
      const orthographic = camera as THREE.OrthographicCamera;
      orthographic.near = 0.01;
      orthographic.far = Math.max((fit.distance + fit.depth) * 4, 10_000);
      orthographic.zoom = Math.max(fit.zoom, 0.0001);
      orthographic.updateProjectionMatrix();
      controls.minDistance = fit.distance;
      controls.maxDistance = fit.distance;
    }

    camera.lookAt(target);
    controls.target.copy(target);
    controls.update();

    // El encuadre recién calculado es la referencia compartida del split.
    if (sync) {
      sync.activePane = paneId;
      sync.position.copy(camera.position);
      sync.up.copy(camera.up);
      if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
        sync.zoom = (camera as THREE.OrthographicCamera).zoom;
      }
      sync.target.copy(controls.target);
      for (const listener of sync.listeners) listener();
    }
  }, [camera, controls, scene, bounds, view, fitToken, viewToken, sync, paneId, hasSize]);

  return null;
}

interface ModelLayerProps {
  model: PymasModel;
  result: PatternResultData | null;
  bounds: ModelBounds;
  colorForFrame?: (frameId: string) => string | null;
  renderModeOverride?: RenderMode;
  opacityOverride?: number;
  /** Capa B superpuesta: solo barras y nudos, sin cargas ni diagramas. */
  ghost?: boolean;
  selectable?: boolean;
}

function ModelLayer({
  model,
  result,
  bounds,
  colorForFrame,
  renderModeOverride,
  opacityOverride,
  ghost = false,
  selectable = false,
}: ModelLayerProps) {
  const renderMode = useModelStore((state) => state.renderMode);
  const colorMode = useModelStore((state) => state.colorMode);
  const opacity = useModelStore((state) => state.opacity);
  const sectionScale = useModelStore((state) => state.sectionScale);
  const loadScale = useModelStore((state) => state.loadScale);
  const loadArrowMode = useModelStore((state) => state.loadArrowMode);
  const heatmapMode = useModelStore((state) => state.heatmapMode);
  const activePatternId = useModelStore((state) => state.activePatternId);
  // Cargas del caso activo: el patrón (factor 1) o la combinación con sus
  // factores. Las envolventes no tienen un estado de carga único: se ocultan.
  const resultMode = useModelStore((state) => state.resultMode);
  const activeCombinationId = useModelStore((state) => state.activeCombinationId);
  const loadFactors = useMemo<LoadFactors | null>(() => {
    if (resultMode === "pattern") {
      return activePatternId ? { [activePatternId]: 1 } : null;
    }
    if (resultMode === "combination" && activeCombinationId) {
      return model.loadCombinations[activeCombinationId]?.factors ?? null;
    }
    return null;
  }, [resultMode, activePatternId, activeCombinationId, model]);
  const showNodes = useModelStore((state) => state.showNodes);
  const showLabels = useModelStore((state) => state.showLabels);
  const showSupports = useModelStore((state) => state.showSupports);
  const showReleases = useModelStore((state) => state.showReleases);
  const showLoads = useModelStore((state) => state.showLoads);
  const showDeformed = useModelStore((state) => state.showDeformed);
  const showForceDiagrams = useModelStore((state) => state.showForceDiagrams);
  const showReactions = useModelStore((state) => state.showReactions);
  const deformedRenderMode = useModelStore((state) => state.deformedRenderMode);
  // Con la deformada extruida el sólido original se oculta: su posición queda
  // representada por la estructura fantasma.
  const hideUndeformed =
    !ghost && Boolean(result) && showDeformed && deformedRenderMode === "extruded";

  return (
    <group>
      {!hideUndeformed && (
        <FrameMesh
          model={model}
          result={result}
          heatmapMode={heatmapMode}
          renderMode={renderModeOverride ?? renderMode}
          colorMode={colorMode}
          opacity={opacityOverride ?? opacity}
          sectionScale={sectionScale}
          diagonal={bounds.diagonal}
          colorForFrame={colorForFrame}
        />
      )}
      {!ghost && result && showDeformed && (
        <DeformedStructure
          model={model}
          result={result}
          diagonal={bounds.diagonal}
        />
      )}
      {!ghost && result && showForceDiagrams && (
        <ForceDiagrams3D model={model} result={result} />
      )}
      {!ghost && result && showReactions && (
        <ReactionVectors
          model={model}
          result={result}
          diagonal={bounds.diagonal}
        />
      )}
      <NodeMarkers
        model={model}
        showNodes={showNodes}
        showSupports={ghost ? false : showSupports}
        showLabels={selectable ? showLabels : false}
        diagonal={bounds.diagonal}
      />
      {!ghost && (
        <ReleaseMarkers
          model={model}
          showReleases={showReleases}
          sectionScale={sectionScale}
          diagonal={bounds.diagonal}
        />
      )}
      {!ghost && showLoads && (
        <LoadVectors
          model={model}
          factors={loadFactors}
          loadScale={loadScale}
          diagonal={bounds.diagonal}
          arrowMode={loadArrowMode}
        />
      )}
      {selectable && (
        <>
          <SelectionTargets model={model} diagonal={bounds.diagonal} />
          <SelectionHighlight model={model} diagonal={bounds.diagonal} />
          {result && <ChartCursorMarker model={model} diagonal={bounds.diagonal} />}
        </>
      )}
    </group>
  );
}

function Grid({ bounds }: { bounds: ModelBounds }) {
  const showGrid = useModelStore((state) => state.showGrid);
  const theme = useThemeStore((state) => state.theme);
  const grid = useMemo(() => niceGridSize(bounds.diagonal), [bounds.diagonal]);
  if (!showGrid) return null;

  const light = theme === "light";
  return (
    <gridHelper
      args={[
        grid.size,
        grid.divisions,
        light ? "#b3c0ce" : "#334155",
        light ? "#e1e8ef" : "#111c2e",
      ]}
      position={[bounds.center[0], bounds.center[1], 0]}
      rotation={[Math.PI / 2, 0, 0]}
    />
  );
}

/**
 * Controles de órbita con sincronización opcional entre los dos paneles del
 * modo dividido: el panel con el que interactúa el usuario publica su cámara y
 * el otro la aplica sin devolver el evento (evita bucles).
 */
function PaneControls({
  id,
  sync,
}: {
  id: string;
  sync: CameraSyncState | null;
}) {
  const camera = useThree((state) => state.camera);
  const controls = useThree((state) => state.controls) as OrbitControlsLike | null;
  const applying = useRef(false);

  useEffect(() => {
    if (!sync || !controls) return;
    const apply = () => {
      if (sync.activePane === id) return;
      applying.current = true;
      camera.position.copy(sync.position);
      camera.up.copy(sync.up);
      if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
        (camera as THREE.OrthographicCamera).zoom = sync.zoom;
        camera.updateProjectionMatrix();
      }
      controls.target.copy(sync.target);
      camera.lookAt(sync.target);
      controls.update();
      applying.current = false;
    };
    sync.listeners.add(apply);
    return () => {
      sync.listeners.delete(apply);
    };
  }, [camera, controls, id, sync]);

  const handleChange = () => {
    if (!sync || applying.current || sync.activePane !== id || !controls) return;
    sync.position.copy(camera.position);
    sync.up.copy(camera.up);
    if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
      sync.zoom = (camera as THREE.OrthographicCamera).zoom;
    }
    sync.target.copy(controls.target);
    for (const listener of sync.listeners) listener();
  };

  return (
    <OrbitControls
      makeDefault
      enableDamping
      dampingFactor={0.08}
      rotateSpeed={0.8}
      zoomSpeed={1.15}
      panSpeed={0.85}
      screenSpacePanning
      onStart={() => {
        if (sync) sync.activePane = id;
      }}
      onChange={handleChange}
    />
  );
}

/**
 * Puente entre el renderer de three y la exportación PNG. Re-renderiza a mayor
 * pixel ratio y con el fondo solicitado (oscuro o blanco para informes).
 */
function CaptureBridge({ id }: { id: string }) {
  const gl = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);
  const camera = useThree((state) => state.camera);
  const size = useThree((state) => state.size);

  useEffect(() => {
    const capture = (
      scale: number,
      background: CaptureBackground,
    ): HTMLCanvasElement | null => {
      const previousRatio = gl.getPixelRatio();
      const previousSize = gl.getSize(new THREE.Vector2());
      const previousBackground = scene.background;
      const previousToneMapping = gl.toneMapping;
      const brightenDark =
        background === "dark" && useThemeStore.getState().theme === "light";
      const restorePalette = applyCapturePalette(
        scene,
        background,
        brightenDark,
      );
      try {
        scene.background = new THREE.Color(
          background === "white" ? "#ffffff" : "#060a13",
        );
        // Sin tone mapping los colores de captura conservan la saturación.
        if (background === "white" || brightenDark) {
          gl.toneMapping = THREE.NoToneMapping;
        }
        gl.setPixelRatio(scale);
        gl.setSize(size.width, size.height, false);
        gl.render(scene, camera);
        const source = gl.domElement;
        const output = document.createElement("canvas");
        output.width = source.width;
        output.height = source.height;
        const context = output.getContext("2d");
        if (!context) return null;
        context.drawImage(source, 0, 0);
        // Etiquetas HTML (valores de diagramas, reacciones…) encima del 3D.
        const cssWidth = source.getBoundingClientRect().width;
        if (cssWidth > 0) {
          drawHtmlOverlays(context, source, output.width / cssWidth);
        }
        return output;
      } finally {
        restorePalette();
        scene.background = previousBackground;
        gl.toneMapping = previousToneMapping;
        gl.setPixelRatio(previousRatio);
        gl.setSize(previousSize.x, previousSize.y, false);
        gl.render(scene, camera);
      }
    };
    return registerCapture(id, capture);
  }, [gl, scene, camera, size.width, size.height]);

  return null;
}

interface ScenePaneProps {
  id: string;
  bounds: ModelBounds;
  projection: "perspective" | "orthographic";
  sync: CameraSyncState | null;
  onBackgroundClick: () => void;
  children: ReactNode;
}

function ScenePane({
  id,
  bounds: modelSpaceBounds,
  projection,
  sync,
  onBackgroundClick,
  children,
}: ScenePaneProps) {
  const view = useModelStore((state) => state.view);
  const upAxis = useModelStore((state) => state.upAxis);
  // Cámara, grilla y luces viven en la vista (Z-up); el modelo va rotado.
  const bounds = useMemo(
    () => toViewBounds(modelSpaceBounds, upAxis),
    [modelSpaceBounds, upAxis],
  );
  const modelRotation = upAxisQuaternion(upAxis);
  const gizmoLabels = viewAxisNames(upAxis);
  const fitToken = useModelStore((state) => state.fitToken);
  const viewToken = useModelStore((state) => state.viewToken);
  const theme = useThemeStore((state) => state.theme);
  const light = theme === "light";
  const pointerDown = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const handleDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      pointerDown.current = { x: event.clientX, y: event.clientY };
    };
    window.addEventListener("pointerdown", handleDown, true);
    return () => window.removeEventListener("pointerdown", handleDown, true);
  }, []);

  const distance = Math.max(bounds.diagonal * 1.6, 1);
  const initialPosition: [number, number, number] = [
    bounds.center[0] + distance,
    bounds.center[1] - distance,
    bounds.center[2] + distance * 0.82,
  ];

  return (
    <Canvas
      key={projection}
      dpr={[1, 1.75]}
      orthographic={projection === "orthographic"}
      camera={
        projection === "perspective"
          ? {
              position: initialPosition,
              fov: 42,
              near: 0.01,
              far: 1e7,
            }
          : {
              position: initialPosition,
              zoom: 1,
              near: 0.01,
              far: 1e7,
            }
      }
      gl={{
        antialias: true,
        powerPreference: "high-performance",
        preserveDrawingBuffer: true,
      }}
      onCreated={({ gl }) => {
        gl.toneMapping = THREE.ACESFilmicToneMapping;
        gl.toneMappingExposure = 1.1;
      }}
      onPointerMissed={(event) => {
        const start = pointerDown.current;
        pointerDown.current = null;
        if (!start || event.button !== 0) return;
        const travelled = Math.hypot(
          event.clientX - start.x,
          event.clientY - start.y,
        );
        if (travelled > 5) return;
        onBackgroundClick();
      }}
    >
      <color attach="background" args={[light ? "#f8fafc" : "#060a13"]} />

      <ambientLight intensity={light ? 0.72 : 0.42} />
      <hemisphereLight
        args={
          light ? ["#ffffff", "#dbe4ee", 0.62] : ["#dbeafe", "#0f172a", 0.95]
        }
      />
      <directionalLight
        position={[
          bounds.center[0] + bounds.diagonal * 1.2,
          bounds.center[1] - bounds.diagonal * 1.6,
          bounds.center[2] + bounds.diagonal * 2.1,
        ]}
        intensity={light ? 1.15 : 1.7}
      />
      <directionalLight
        position={[
          bounds.center[0] - bounds.diagonal * 1.5,
          bounds.center[1] + bounds.diagonal * 1.2,
          bounds.center[2] + bounds.diagonal * 0.9,
        ]}
        color={light ? "#dbeafe" : "#93c5fd"}
        intensity={light ? 0.32 : 0.55}
      />

      <Grid bounds={bounds} />
      <group name={FIT_CONTENT_NAME} quaternion={modelRotation}>
        {children}
      </group>

      <PaneControls id={id} sync={sync} />
      <CameraRig
        bounds={bounds}
        view={view}
        fitToken={fitToken}
        viewToken={viewToken}
        sync={sync}
        paneId={id}
      />

      <GizmoHelper alignment="bottom-right" margin={[68, 68]}>
        <GizmoViewport
          labels={gizmoLabels}
          axisColors={[
            AXIS_COLORS[gizmoLabels[0]] ?? "#ef4444",
            AXIS_COLORS[gizmoLabels[1]] ?? "#22c55e",
            AXIS_COLORS[gizmoLabels[2]] ?? "#3b82f6",
          ]}
          labelColor={light ? "#0f172a" : "#e2e8f0"}
          hideNegativeAxes={false}
        />
      </GizmoHelper>
      <CaptureBridge id={id} />
    </Canvas>
  );
}

function PaneBadge({ label, name }: { label: string; name: string }) {
  return (
    <div className="pointer-events-none absolute left-3 top-3 z-10 flex max-w-[70%] items-center gap-2 rounded-lg border border-white/10 bg-slate-950/75 px-2 py-1 text-[10px] backdrop-blur">
      <span className="rounded bg-white/10 px-1.5 py-0.5 font-semibold text-white">
        {label}
      </span>
      <span className="truncate text-slate-400">{name}</span>
    </div>
  );
}

export default function SceneCanvas() {
  const model = useModelStore((state) => state.model);
  const sourceLabel = useModelStore((state) => state.sourceLabel);
  const computedResult = useModelStore((state) => state.computedResult);
  const projection = useModelStore((state) => state.projection);
  const clearSelection = useModelStore((state) => state.clearSelection);

  const compareEnabled = useModelStore((state) => state.compareEnabled);
  const compareModel = useModelStore((state) => state.compareModel);
  const compareSourceLabel = useModelStore((state) => state.compareSourceLabel);
  const compareResult = useModelStore((state) => state.compareResult);
  const compareComparison = useModelStore((state) => state.compareComparison);
  const compareView = useModelStore((state) => state.compareView);
  const compareHeatmap = useModelStore((state) => state.compareHeatmap);

  const comparing = Boolean(compareEnabled && compareModel);
  const split = comparing && compareView === "split";

  const sync = useMemo<CameraSyncState | null>(
    () => (split ? createCameraSync() : null),
    [split],
  );

  const bounds = useMemo<ModelBounds>(() => {
    if (!model) return nodeBounds([]);
    const base = modelBounds(model);
    if (!comparing || !compareModel) return base;
    const other = modelBounds(compareModel);
    const min: Vec3 = [
      Math.min(base.min[0], other.min[0]),
      Math.min(base.min[1], other.min[1]),
      Math.min(base.min[2], other.min[2]),
    ];
    const max: Vec3 = [
      Math.max(base.max[0], other.max[0]),
      Math.max(base.max[1], other.max[1]),
      Math.max(base.max[2], other.max[2]),
    ];
    const center: Vec3 = [
      (min[0] + max[0]) / 2,
      (min[1] + max[1]) / 2,
      (min[2] + max[2]) / 2,
    ];
    const size: Vec3 = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
    return {
      min,
      max,
      center,
      size,
      diagonal: Math.hypot(size[0], size[1], size[2]),
    };
  }, [model, comparing, compareModel]);

  const heatColors = useMemo(
    () =>
      comparing && compareHeatmap
        ? comparisonFrameColorMap(compareComparison)
        : null,
    [comparing, compareHeatmap, compareComparison],
  );

  const colorForBase = useMemo(
    () =>
      heatColors && heatColors.size > 0
        ? (frameId: string) => heatColors.get(frameId) ?? null
        : undefined,
    [heatColors],
  );

  // Vista filtrada (barras ocultas fuera); `bounds` sigue siendo del modelo
  // completo para que la grilla y la cámara no salten al ocultar.
  const visibleBase = useVisibleModel(model);
  const visibleCompare = useVisibleModel(compareModel);

  if (!model || !visibleBase) {
    return (
      <div className="absolute inset-0">
        <ScenePane
          id="a"
          bounds={bounds}
          projection={projection}
          sync={null}
          onBackgroundClick={clearSelection}
        >
          {null}
        </ScenePane>
      </div>
    );
  }

  const baseLayer = (
    <ModelLayer
      model={visibleBase}
      result={computedResult}
      bounds={bounds}
      colorForFrame={colorForBase}
      selectable
    />
  );

  if (!split) {
    return (
      <div className="absolute inset-0">
        <ScenePane
          id="a"
          bounds={bounds}
          projection={projection}
          sync={null}
          onBackgroundClick={clearSelection}
        >
          {baseLayer}
          {comparing && visibleCompare && (
            <ModelLayer
              model={visibleCompare}
              result={compareResult}
              bounds={bounds}
              colorForFrame={() => "#f59e0b"}
              renderModeOverride="wire"
              opacityOverride={0.62}
              ghost
            />
          )}
        </ScenePane>
      </div>
    );
  }

  return (
    <div className="absolute inset-0 flex">
      <div className="relative min-w-0 flex-1">
        <ScenePane
          id="a"
          bounds={bounds}
          projection={projection}
          sync={sync}
          onBackgroundClick={clearSelection}
        >
          {baseLayer}
        </ScenePane>
        <PaneBadge label="A · Base" name={sourceLabel ?? "Modelo base"} />
      </div>
      <div className="w-px shrink-0 bg-white/10" />
      <div className="relative min-w-0 flex-1">
        <ScenePane
          id="b"
          bounds={bounds}
          projection={projection}
          sync={sync}
          onBackgroundClick={clearSelection}
        >
          {visibleCompare && (
            <ModelLayer
              model={visibleCompare}
              result={compareResult}
              bounds={bounds}
            />
          )}
        </ScenePane>
        <PaneBadge
          label="B · Modificado"
          name={compareSourceLabel ?? "Modelo modificado"}
        />
      </div>
    </div>
  );
}
