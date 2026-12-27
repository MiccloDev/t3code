import type {
  AssemblyClearanceReport,
  AssemblyMassProperties,
} from "@t3tools/shared/build3dAnalysis";
import type { CompiledManifoldMesh } from "@t3tools/shared/build3dManifold";
import { useEffect, useLayoutEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { GTAOPass } from "three/examples/jsm/postprocessing/GTAOPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { observeResize } from "~/lib/observeResize";
import {
  applyOverhangHeatmap,
  applyVertexStressHeatmap,
  applyWallThicknessHeatmap,
  buildAssemblyScene,
  buildOverhangSupportColumns,
  compiledMeshToBufferGeometry,
  sliceAssemblyLayerToolpathsAsync,
  sliceCompiledMeshSplitAsync,
  type BuiltPartEntry,
  type OverhangSummary,
  type PartStressSummary,
  type StressLoadDirection,
  type WallThicknessSummary,
} from "./build3dGeometry";
import {
  applyTriplanarBoxUVs,
  createStudioSoftboxEnv,
  drawDisplayCanvas,
  getEditorStudioBackdrop,
  getSectionCutHatchTexture,
  type Build3DStudioPreset,
} from "./build3dMaterials";
import { createStudioPathTracer, type PathTracerHandle } from "./build3dPathTracer";
import { computePartOverlaps, type Build3DOverlapBox, type Build3DSpec } from "./build3dSchema";
import { addTrays, addTryScene, type Build3DTryScene } from "./build3dScenes";
import { Build3DViewCube } from "./Build3DViewCube";

export type Build3DCameraPreset = "iso" | "front" | "back" | "side" | "left" | "top" | "under";
export type Build3DToolMode = "select" | "measure" | "section" | "change";
export type Build3DGizmoMode = "none" | "translate" | "rotate";
export type Build3DSectionAxis = "x" | "y" | "z";
export type Build3DAnalysisMode = "none" | "stress" | "overhang" | "thickness" | "clearance";

export interface Build3DMeasurement {
  readonly p1: readonly [number, number, number];
  readonly p2: readonly [number, number, number];
  readonly distanceMm: number;
  readonly dx: number;
  readonly dy: number;
  readonly dz: number;
  readonly snapLabel?: string | undefined;
}

export interface Build3DChangePin {
  readonly partId: string;
  readonly partName: string;
  readonly pointMm: readonly [number, number, number];
}

export interface Build3DViewportHandle {
  readonly capturePngBlob: (options?: { readonly studioClean?: boolean }) => Promise<Blob | null>;
}

export interface Build3DViewportProps {
  readonly spec: Build3DSpec;
  readonly compiledMeshes?: ReadonlyMap<string, CompiledManifoldMesh> | null | undefined;
  readonly exactOverlaps?: ReadonlyArray<Build3DOverlapBox> | null | undefined;
  readonly massProperties?: AssemblyMassProperties | null | undefined;
  readonly clearanceReport?: AssemblyClearanceReport | null | undefined;
  readonly compareSpec?: Build3DSpec | null | undefined;
  readonly mode: "editor" | "try" | "plate" | "trays" | "assembly";
  readonly studioPreset?: Build3DStudioPreset | undefined;
  readonly pathTrace?: boolean | undefined;
  readonly turntable?: boolean | undefined;
  readonly showCenterOfMass?: boolean | undefined;
  readonly poweredOffPartIds?: ReadonlySet<string> | undefined;
  readonly tryScene?: Build3DTryScene | undefined;
  readonly enableAo?: boolean | undefined;
  readonly trayFallback?: string;
  readonly toolMode: Build3DToolMode;
  readonly gizmoMode?: Build3DGizmoMode | undefined;
  readonly selectedPartId: string | null;
  readonly highlightedPartIds: ReadonlySet<string>;
  readonly hiddenPartIds: ReadonlySet<string>;
  readonly assemblyCompletedPartIds?: ReadonlySet<string> | undefined;
  readonly assemblyActivePartIds?: ReadonlySet<string> | undefined;
  readonly wireframe: boolean;
  readonly xray: boolean;
  readonly explodeAmount: number;
  readonly sectionAxis: Build3DSectionAxis;
  readonly sectionPosition: number;
  readonly showCollisions?: boolean | undefined;
  readonly analysisMode?: Build3DAnalysisMode | undefined;
  readonly stressOverlay: boolean;
  readonly stressPartId: string | null;
  readonly stressLoadNewtons: number;
  readonly stressDirection: StressLoadDirection;
  readonly motionValues: Readonly<Record<string, number>>;
  readonly spinningPartIds?: ReadonlySet<string> | undefined;
  readonly playingMotion: boolean;
  readonly showAllCallouts?: boolean | undefined;
  readonly measurement: Build3DMeasurement | null;
  readonly changePin: Build3DChangePin | null;
  readonly buildPlateBedMm?: readonly [number, number, number] | undefined;
  readonly plateLayerHeightMm?: number | null | undefined;
  readonly playPlatePrint?: boolean | undefined;
  readonly cameraPresetRequest: {
    readonly id: number;
    readonly preset: Build3DCameraPreset;
  } | null;
  readonly viewportHandleRef?: { current: Build3DViewportHandle | null } | undefined;
  readonly onSelectPart: (partId: string | null) => void;
  readonly onPathTraceSamples?: ((samples: number, maxSamples: number) => void) | undefined;
  readonly onTransformPart?:
    | ((
        partId: string,
        next: {
          readonly position: readonly [number, number, number];
          readonly rotation: readonly [number, number, number];
        },
      ) => void)
    | undefined;
  readonly onSetMotionValue: (partId: string, value: number) => void;
  readonly onTriggerPartMotion: (partId: string) => void;
  readonly onMeasurementChange: (measurement: Build3DMeasurement | null) => void;
  readonly onChangePin: (pin: Build3DChangePin | null) => void;
  readonly onStressSummary?: ((summary: PartStressSummary | null) => void) | undefined;
  readonly onOverhangSummary?: ((summary: OverhangSummary | null) => void) | undefined;
  readonly onThicknessSummary?: ((summary: WallThicknessSummary | null) => void) | undefined;
}

interface LabelEntry {
  readonly element: HTMLElement;
  readonly anchor: THREE.Vector3;
  readonly entry?: BuiltPartEntry;
}

interface ThreeRuntime {
  readonly guides: THREE.Group;
  readonly shadowFloor: THREE.Mesh;
  readonly keyLight: THREE.DirectionalLight;
  readonly hemi: THREE.HemisphereLight;
  envRenderTarget: THREE.WebGLRenderTarget;
  envPreset: Build3DStudioPreset;
  labels: LabelEntry[];
  readonly renderer: THREE.WebGLRenderer;
  readonly composer: EffectComposer | null;
  readonly gtaoPass: GTAOPass | null;
  readonly bloomPass: UnrealBloomPass | null;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  readonly transformControls: TransformControls;
  readonly clippingPlane: THREE.Plane;
  readonly measureGroup: THREE.Group;
  readonly pinGroup: THREE.Group;
  readonly plateGroup: THREE.Group;
  readonly layerContourGroup: THREE.Group;
  readonly compareGroup: THREE.Group;
  readonly supportGroup: THREE.Group;
  readonly sectionCapGroup: THREE.Group;
  readonly collisionGroup: THREE.Group;
  readonly comGroup: THREE.Group;
  readonly clearanceGroup: THREE.Group;
  readonly explodeGroup: THREE.Group;
  readonly nozzleGroup: THREE.Group;
  assemblyRoot: THREE.Group | null;
  entries: ReadonlyArray<BuiltPartEntry>;
  displayStateByPartId: Map<string, string>;
  pathTracer: PathTracerHandle | null;
  pathTraceKey: string | null;
  pathTraceGeneration: number;
  lastReportedSamples: number;
  pathTraceYieldTimer: number | null;
  layerToolpathPoints: Array<readonly [number, number, number]>;
  nozzleProgress: number;
  sectionGeneration: number;
  sectionManifoldActive: boolean;
  lastSectionKey: string | null;
  layerContourGeneration: number;
  lastLayerContourKey: string | null;
  assemblyBox: THREE.Box3;
  assemblyCenter: THREE.Vector3;
  assemblyRadius: number;
  animatedMotion: Record<string, number>;
  spinAngle: number;
  rafId: number | null;
  lastFrameMs: number;
  playing: boolean;
  hasActiveSpinners: boolean;
  gizmoDragging: boolean;
  cameraInitializedKey: string | null;
  disposed: boolean;
  measureAnchor: THREE.Vector3 | null;
  requestRender: () => void;
}

const RAD_TO_DEG = 180 / Math.PI;

function disposeObjectTree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (
      obj instanceof THREE.Mesh ||
      obj instanceof THREE.LineSegments ||
      obj instanceof THREE.Line
    ) {
      obj.geometry.dispose();
      if (Array.isArray(obj.material)) {
        for (const mat of obj.material) mat.dispose();
      } else {
        // Shared procedural bump/roughness maps live in build3dMaterials cache; only dispose per-mesh diffuse decals/maps.
        if (obj.material.map instanceof THREE.CanvasTexture && obj.userData?.isLabel) {
          obj.material.map.dispose();
        }
        obj.material.dispose();
      }
    }
  });
}

function clearGroup(group: THREE.Group): void {
  while (group.children.length > 0) {
    const child = group.children[0]!;
    group.remove(child);
    disposeObjectTree(child);
  }
}

function applyCameraPreset(
  camera: THREE.PerspectiveCamera,
  controls: OrbitControls,
  center: THREE.Vector3,
  radius: number,
  preset: Build3DCameraPreset,
): void {
  const dist = Math.max(radius * 2.95, 95);
  switch (preset) {
    case "front":
      camera.position.set(center.x, center.y, center.z + dist);
      break;
    case "back":
      camera.position.set(center.x, center.y, center.z - dist);
      break;
    case "side":
      camera.position.set(center.x + dist, center.y, center.z);
      break;
    case "left":
      camera.position.set(center.x - dist, center.y, center.z);
      break;
    case "top":
      camera.position.set(center.x, center.y + dist, center.z + 0.01);
      break;
    case "under":
      camera.position.set(
        center.x + dist * 0.45,
        Math.max(-radius * 0.55, center.y - dist * 0.42),
        center.z + dist * 0.72,
      );
      break;
    case "iso":
    default:
      camera.position.set(center.x + dist * 0.62, center.y + dist * 0.48, center.z + dist * 0.78);
      break;
  }
  controls.target.copy(center);
  controls.update();
}

function buildDedicatedPrinterBed(bedMm: readonly [number, number, number]): THREE.Group {
  const group = new THREE.Group();
  const [bx, by] = bedMm;
  const hw = bx / 2;
  const hd = by / 2;

  // Textured PEI build plate whose top surface rests flush at y = 0.
  const plateMat = new THREE.MeshStandardMaterial({
    color: 0x1a1f28,
    roughness: 0.76,
    metalness: 0.14,
  });
  const plate = new THREE.Mesh(new THREE.BoxGeometry(bx, 1.2, by), plateMat);
  plate.position.set(0, -0.6, 0);
  plate.receiveShadow = true;
  group.add(plate);

  // Crisp 10mm minor and 50mm major millimeter lines slightly above plate surface.
  const minorPts: number[] = [];
  const majorPts: number[] = [];
  const pushSeg = (arr: number[], x1: number, z1: number, x2: number, z2: number) => {
    arr.push(x1, 0.06, z1, x2, 0.06, z2);
  };
  for (let x = -Math.floor(hw / 10) * 10; x <= hw; x += 10) {
    pushSeg(Math.abs(x) % 50 === 0 ? majorPts : minorPts, x, -hd, x, hd);
  }
  for (let z = -Math.floor(hd / 10) * 10; z <= hd; z += 10) {
    pushSeg(Math.abs(z) % 50 === 0 ? majorPts : minorPts, -hw, z, hw, z);
  }
  const minorGeom = new THREE.BufferGeometry();
  minorGeom.setAttribute("position", new THREE.Float32BufferAttribute(minorPts, 3));
  group.add(new THREE.LineSegments(minorGeom, new THREE.LineBasicMaterial({ color: 0x28303d })));

  const majorGeom = new THREE.BufferGeometry();
  majorGeom.setAttribute("position", new THREE.Float32BufferAttribute(majorPts, 3));
  group.add(new THREE.LineSegments(majorGeom, new THREE.LineBasicMaterial({ color: 0x414e63 })));

  // Clean cyan bed perimeter + front-edge orientation notch
  const borderGeom = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(-hw, 0.12, -hd),
    new THREE.Vector3(hw, 0.12, -hd),
    new THREE.Vector3(hw, 0.12, hd),
    new THREE.Vector3(-hw, 0.12, hd),
    new THREE.Vector3(-hw, 0.12, -hd),
  ]);
  group.add(new THREE.Line(borderGeom, new THREE.LineBasicMaterial({ color: 0x38bdf8 })));
  return group;
}

function rebuildSectionCaps(
  runtime: ThreeRuntime,
  sectionActive: boolean,
  axis: Build3DSectionAxis,
  isPlateLayer: boolean,
): void {
  if (!sectionActive || runtime.entries.length === 0) {
    if (runtime.lastSectionKey !== null) {
      runtime.sectionGeneration += 1;
      runtime.lastSectionKey = null;
      runtime.sectionManifoldActive = false;
      clearGroup(runtime.sectionCapGroup);
      for (const entry of runtime.entries) {
        entry.mesh.visible = true;
      }
    }
    return;
  }

  const plane = runtime.clippingPlane.clone();
  const visibleKey = runtime.entries
    .map((e) => `${e.part.id}:${e.group.visible ? 1 : 0}:${e.compiledMesh ? 1 : 0}`)
    .join(",");
  const nextSectionKey = `${isPlateLayer ? "layer" : axis}:${plane.constant.toFixed(2)}:${visibleKey}`;
  if (runtime.lastSectionKey === nextSectionKey) {
    if (runtime.sectionManifoldActive) {
      runtime.renderer.localClippingEnabled = false;
      for (const entry of runtime.entries) {
        if (entry.compiledMesh) {
          entry.mesh.visible = false;
          entry.edges.visible = false;
          if (entry.decal) entry.decal.visible = false;
        }
      }
    }
    return;
  }

  runtime.lastSectionKey = nextSectionKey;
  runtime.sectionGeneration += 1;
  const gen = runtime.sectionGeneration;
  clearGroup(runtime.sectionCapGroup);
  runtime.sectionManifoldActive = false;
  const hasCompiled = runtime.entries.some((e) => e.compiledMesh !== undefined);

  if (hasCompiled) {
    // Keep instant hardware clipping while C++ Manifold computes exact per-part watertight cuts + hatched caps (~12ms).
    for (const entry of runtime.entries) {
      entry.mesh.visible = true;
    }
    const candidates = runtime.entries.filter(
      (entry) => entry.group.visible && entry.compiledMesh !== undefined,
    );
    void Promise.all(
      candidates.map(async (entry) => {
        const invMat = entry.mesh.matrixWorld.clone().invert();
        const localPlane = plane.clone().applyMatrix4(invMat);
        const sliced = await sliceCompiledMeshSplitAsync(
          entry.compiledMesh!,
          [localPlane.normal.x, localPlane.normal.y, localPlane.normal.z],
          -localPlane.constant,
        );
        return { entry, sliced };
      }),
    ).then((results) => {
      if (runtime.disposed || runtime.sectionGeneration !== gen) return;
      clearGroup(runtime.sectionCapGroup);
      const hatchTex = getSectionCutHatchTexture();
      for (const { entry, sliced } of results) {
        entry.mesh.visible = false;
        entry.edges.visible = false;
        if (entry.decal) entry.decal.visible = false;
        if (!sliced) continue;
        if (sliced.body.indices.length > 0) {
          const geom = compiledMeshToBufferGeometry(sliced.body);
          geom.applyMatrix4(entry.mesh.matrixWorld);
          const slicedMat = entry.baseMaterial.clone();
          slicedMat.clippingPlanes = [];
          const slicedMesh = new THREE.Mesh(geom, slicedMat);
          slicedMesh.castShadow = entry.part.material !== "glass";
          slicedMesh.receiveShadow = true;
          slicedMesh.userData = { partId: entry.part.id };
          const slicedEdges = new THREE.LineSegments(
            new THREE.EdgesGeometry(geom, 38),
            new THREE.LineBasicMaterial({
              color: 0x111316,
              transparent: true,
              opacity: 0.36,
            }),
          );
          runtime.sectionCapGroup.add(slicedMesh, slicedEdges);
        }
        if (sliced.capIndices.length > 0) {
          const capGeom = new THREE.BufferGeometry();
          capGeom.setAttribute(
            "position",
            new THREE.BufferAttribute(sliced.capPositions.slice(), 3),
          );
          capGeom.setIndex(new THREE.BufferAttribute(sliced.capIndices.slice(), 1));
          capGeom.applyMatrix4(entry.mesh.matrixWorld);
          capGeom.computeVertexNormals();
          applyTriplanarBoxUVs(capGeom, 14);
          const capColor = entry.baseMaterial.color.clone().multiplyScalar(0.84);
          const capMat = new THREE.MeshStandardMaterial({
            color: capColor,
            map: hatchTex,
            roughness: 0.56,
            metalness: 0.08,
            envMapIntensity: 0.65,
          });
          const capMesh = new THREE.Mesh(capGeom, capMat);
          capMesh.receiveShadow = true;
          capMesh.userData = { partId: entry.part.id };
          const capOutline = new THREE.LineSegments(
            new THREE.EdgesGeometry(capGeom, 12),
            new THREE.LineBasicMaterial({
              color: isPlateLayer ? 0x22d3ee : 0xf97316,
              transparent: true,
              opacity: isPlateLayer ? 0.92 : 0.72,
            }),
          );
          runtime.sectionCapGroup.add(capMesh, capOutline);
        }
      }
      runtime.sectionManifoldActive = true;
      runtime.renderer.localClippingEnabled = false;
      runtime.requestRender();
    });
    return;
  }

  // Fallback stencil cap when Manifold meshes are not yet compiled
  const backMat = new THREE.MeshBasicMaterial({
    depthWrite: false,
    depthTest: false,
    colorWrite: false,
    stencilWrite: true,
    stencilFunc: THREE.AlwaysStencilFunc,
    side: THREE.BackSide,
    stencilFail: THREE.IncrementWrapStencilOp,
    stencilZFail: THREE.IncrementWrapStencilOp,
    stencilZPass: THREE.IncrementWrapStencilOp,
    clippingPlanes: [plane],
  });
  const frontMat = new THREE.MeshBasicMaterial({
    depthWrite: false,
    depthTest: false,
    colorWrite: false,
    stencilWrite: true,
    stencilFunc: THREE.AlwaysStencilFunc,
    side: THREE.FrontSide,
    stencilFail: THREE.DecrementWrapStencilOp,
    stencilZFail: THREE.DecrementWrapStencilOp,
    stencilZPass: THREE.DecrementWrapStencilOp,
    clippingPlanes: [plane],
  });

  for (const entry of runtime.entries) {
    if (!entry.group.visible || entry.part.material === "glass") continue;
    const geomBack = entry.mesh.geometry.clone();
    geomBack.applyMatrix4(entry.mesh.matrixWorld);
    const backMesh = new THREE.Mesh(geomBack, backMat.clone());
    backMesh.renderOrder = 1;

    const geomFront = entry.mesh.geometry.clone();
    geomFront.applyMatrix4(entry.mesh.matrixWorld);
    const frontMesh = new THREE.Mesh(geomFront, frontMat.clone());
    frontMesh.renderOrder = 1;

    runtime.sectionCapGroup.add(backMesh, frontMesh);
  }
  backMat.dispose();
  frontMat.dispose();

  const span = Math.max(runtime.assemblyRadius * 4.2, 240);
  const capGeom = new THREE.PlaneGeometry(span, span);
  const capMat = new THREE.MeshStandardMaterial({
    color: 0xf97316,
    roughness: 0.48,
    metalness: 0.08,
    side: THREE.DoubleSide,
    stencilWrite: true,
    stencilRef: 0,
    stencilFunc: THREE.NotEqualStencilFunc,
    stencilFail: THREE.ReplaceStencilOp,
    stencilZFail: THREE.ReplaceStencilOp,
    stencilZPass: THREE.ReplaceStencilOp,
  });
  const capMesh = new THREE.Mesh(capGeom, capMat);
  capMesh.renderOrder = 2;

  const coplanar = new THREE.Vector3();
  plane.coplanarPoint(coplanar);
  capMesh.position.copy(coplanar);
  if (axis === "x") {
    capMesh.rotation.y = Math.PI / 2;
  } else if (axis === "y") {
    capMesh.rotation.x = -Math.PI / 2;
  }
  runtime.sectionCapGroup.add(capMesh);
}

function rebuildOverlays(
  runtime: ThreeRuntime,
  props: Build3DViewportProps,
  floorY: number,
  analysisMode: Build3DAnalysisMode,
  sectionActive: boolean,
): void {
  clearGroup(runtime.measureGroup);
  if (props.measurement) {
    const a = new THREE.Vector3(...props.measurement.p1);
    const b = new THREE.Vector3(...props.measurement.p2);
    const lineGeom = new THREE.BufferGeometry().setFromPoints([a, b]);
    const lineMat = new THREE.LineBasicMaterial({ color: 0xf97316, depthTest: false });
    const line = new THREE.Line(lineGeom, lineMat);
    line.renderOrder = 10;
    const dotGeom = new THREE.SphereGeometry(2.2, 16, 12);
    const dotMat = new THREE.MeshBasicMaterial({ color: 0xf97316, depthTest: false });
    const dotA = new THREE.Mesh(dotGeom, dotMat);
    dotA.position.copy(a);
    dotA.renderOrder = 11;
    const dotB = new THREE.Mesh(dotGeom.clone(), dotMat.clone());
    dotB.position.copy(b);
    dotB.renderOrder = 11;
    runtime.measureGroup.add(line, dotA, dotB);
  }

  clearGroup(runtime.pinGroup);
  if (props.changePin) {
    const p = new THREE.Vector3(...props.changePin.pointMm);
    const pinGeom = new THREE.SphereGeometry(3.2, 18, 14);
    const pinMat = new THREE.MeshBasicMaterial({ color: 0xf97316, depthTest: false });
    const pin = new THREE.Mesh(pinGeom, pinMat);
    pin.position.copy(p);
    pin.renderOrder = 12;
    const ringGeom = new THREE.RingGeometry(4.4, 6.2, 28);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      depthTest: false,
    });
    const ring = new THREE.Mesh(ringGeom, ringMat);
    ring.position.copy(p);
    ring.lookAt(runtime.camera.position);
    ring.renderOrder = 12;
    runtime.pinGroup.add(pin, ring);
  }

  clearGroup(runtime.plateGroup);
  if (props.mode === "plate" && props.buildPlateBedMm) {
    runtime.plateGroup.add(buildDedicatedPrinterBed(props.buildPlateBedMm));
  }

  clearGroup(runtime.supportGroup);
  if (analysisMode === "overhang") {
    runtime.supportGroup.add(
      buildOverhangSupportColumns(runtime.entries, floorY, props.stressPartId),
    );
  }

  clearGroup(runtime.collisionGroup);
  if (props.mode === "editor" && props.showCollisions) {
    const overlaps = props.exactOverlaps ?? computePartOverlaps(props.spec);
    for (const ov of overlaps) {
      const [w, h, d] = ov.dims;
      const boxGeom = new THREE.BoxGeometry(w, h, d);
      const mesh = new THREE.Mesh(
        boxGeom,
        new THREE.MeshBasicMaterial({
          color: 0xef4444,
          transparent: true,
          opacity: 0.32,
          depthWrite: false,
        }),
      );
      mesh.position.set(
        (ov.min[0] + ov.max[0]) / 2,
        (ov.min[1] + ov.max[1]) / 2,
        (ov.min[2] + ov.max[2]) / 2,
      );
      mesh.renderOrder = 8;
      const outline = new THREE.LineSegments(
        new THREE.EdgesGeometry(boxGeom),
        new THREE.LineBasicMaterial({ color: 0xf87171, depthTest: false }),
      );
      outline.position.copy(mesh.position);
      outline.renderOrder = 9;
      runtime.collisionGroup.add(mesh, outline);
    }
  }

  const plateLayerActive =
    props.mode === "plate" &&
    props.plateLayerHeightMm !== null &&
    props.plateLayerHeightMm !== undefined;
  rebuildSectionCaps(runtime, sectionActive, props.sectionAxis, plateLayerActive);

  // Print-plate horizontal Z-layer toolpaths: outer cyan wall, inner amber wall, clipped 20% emerald infill!
  const layerY = props.mode === "plate" ? (props.plateLayerHeightMm ?? null) : null;
  if (layerY === null || !props.compiledMeshes || props.compiledMeshes.size === 0) {
    if (runtime.lastLayerContourKey !== null) {
      runtime.layerContourGeneration += 1;
      runtime.lastLayerContourKey = null;
      clearGroup(runtime.layerContourGroup);
    }
  } else {
    const nextLayerKey = `${props.spec.title}:${props.spec.parts.length}:${layerY.toFixed(2)}`;
    if (runtime.lastLayerContourKey !== nextLayerKey) {
      runtime.lastLayerContourKey = nextLayerKey;
      runtime.layerContourGeneration += 1;
      const lGen = runtime.layerContourGeneration;
      const specSnap = props.spec;
      const meshSnap = props.compiledMeshes;
      void sliceAssemblyLayerToolpathsAsync(specSnap, meshSnap, layerY).then((toolpaths) => {
        if (runtime.disposed || runtime.layerContourGeneration !== lGen) return;
        clearGroup(runtime.layerContourGroup);
        runtime.layerToolpathPoints = [];
        const pushLoopPts = (pts: ReadonlyArray<readonly [number, number]>) => {
          for (const [x, z] of pts) runtime.layerToolpathPoints.push([x, layerY + 0.16, z]);
          if (pts.length > 0)
            runtime.layerToolpathPoints.push([pts[0]![0], layerY + 0.16, pts[0]![1]]);
        };
        for (const loop of toolpaths.outerLoops) {
          if (loop.points.length < 3) continue;
          pushLoopPts(loop.points);
          const pts = loop.points.map(([x, z]) => new THREE.Vector3(x, layerY + 0.14, z));
          pts.push(pts[0]!.clone());
          const line = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(pts),
            new THREE.LineBasicMaterial({
              color: 0x38bdf8,
              transparent: true,
              opacity: 0.98,
              depthTest: false,
            }),
          );
          line.renderOrder = 22;
          runtime.layerContourGroup.add(line);
        }
        for (const loop of toolpaths.innerLoops) {
          if (loop.points.length < 3) continue;
          pushLoopPts(loop.points);
          const pts = loop.points.map(([x, z]) => new THREE.Vector3(x, layerY + 0.12, z));
          pts.push(pts[0]!.clone());
          const line = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(pts),
            new THREE.LineBasicMaterial({
              color: 0xfbbf24,
              transparent: true,
              opacity: 0.92,
              depthTest: false,
            }),
          );
          line.renderOrder = 21;
          runtime.layerContourGroup.add(line);
        }
        if (toolpaths.infillSegments.length > 0) {
          const verts: number[] = [];
          for (const [x0, z0, x1, z1] of toolpaths.infillSegments) {
            verts.push(x0, layerY + 0.1, z0, x1, layerY + 0.1, z1);
            if (runtime.layerToolpathPoints.length < 1800) {
              runtime.layerToolpathPoints.push([x0, layerY + 0.16, z0], [x1, layerY + 0.16, z1]);
            }
          }
          const infillGeom = new THREE.BufferGeometry();
          infillGeom.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
          const infillLines = new THREE.LineSegments(
            infillGeom,
            new THREE.LineBasicMaterial({
              color: 0x34d399,
              transparent: true,
              opacity: 0.85,
              depthTest: false,
            }),
          );
          infillLines.renderOrder = 20;
          runtime.layerContourGroup.add(infillLines);
        }
        runtime.requestRender();
      });
    }
  }

  // 3D Engineering Center-of-Gravity target + vertical plumb-line onto floor support box
  clearGroup(runtime.comGroup);
  if (
    props.showCenterOfMass &&
    props.massProperties &&
    (props.mode === "editor" || props.mode === "try")
  ) {
    const [cx, cy, cz] = props.massProperties.centerOfMass;
    const floor = props.massProperties.supportBounds.floorY;
    const stableColor = props.massProperties.stable ? 0x22c55e : 0xef4444;
    const sphere = new THREE.Mesh(
      new THREE.SphereGeometry(2.8, 20, 14),
      new THREE.MeshBasicMaterial({ color: 0xf59e0b, depthTest: false }),
    );
    sphere.position.set(cx, cy, cz);
    sphere.renderOrder = 14;
    const crossVerts = [
      cx - 8,
      cy,
      cz,
      cx + 8,
      cy,
      cz,
      cx,
      cy - 8,
      cz,
      cx,
      cy + 8,
      cz,
      cx,
      cy,
      cz - 8,
      cx,
      cy,
      cz + 8,
    ];
    const crossGeom = new THREE.BufferGeometry();
    crossGeom.setAttribute("position", new THREE.Float32BufferAttribute(crossVerts, 3));
    const cross = new THREE.LineSegments(
      crossGeom,
      new THREE.LineBasicMaterial({ color: 0x0f172a, depthTest: false }),
    );
    cross.renderOrder = 15;

    const plumbGeom = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(cx, cy, cz),
      new THREE.Vector3(cx, floor + 0.2, cz),
    ]);
    const plumb = new THREE.Line(
      plumbGeom,
      new THREE.LineBasicMaterial({
        color: stableColor,
        transparent: true,
        opacity: 0.9,
        depthTest: false,
      }),
    );
    plumb.renderOrder = 13;

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(3.2, 4.8, 32),
      new THREE.MeshBasicMaterial({
        color: stableColor,
        side: THREE.DoubleSide,
        depthTest: false,
      }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(cx, floor + 0.25, cz);
    ring.renderOrder = 13;
    runtime.comGroup.add(sphere, cross, plumb, ring);
  }

  // 3D Inter-part Clearance markers when Clearance mode is active
  clearGroup(runtime.clearanceGroup);
  if (analysisMode === "clearance" && props.clearanceReport) {
    for (const pair of props.clearanceReport.pairs) {
      if (pair.classification === "loose") continue;
      const colorHex =
        pair.classification === "interference"
          ? 0xef4444
          : pair.classification === "fused"
            ? 0xf97316
            : pair.classification === "tight"
              ? 0xeab308
              : 0x22c55e;
      const marker = new THREE.Mesh(
        new THREE.SphereGeometry(2.2, 16, 12),
        new THREE.MeshBasicMaterial({ color: colorHex, depthTest: false }),
      );
      marker.position.set(pair.pointMm[0], pair.pointMm[1], pair.pointMm[2]);
      marker.renderOrder = 16;
      runtime.clearanceGroup.add(marker);
    }
  }

  // Exploded assembly dashed mechanical trace lines connecting each exploded part back to its assembled home
  clearGroup(runtime.explodeGroup);
  if (props.explodeAmount > 0.02 && props.mode === "editor") {
    const lineMat = new THREE.LineDashedMaterial({
      color: 0x38bdf8,
      dashSize: 2.5,
      gapSize: 2.0,
      transparent: true,
      opacity: 0.65,
    });
    for (const entry of runtime.entries) {
      if (!entry.group.visible || entry.parentId) continue;
      if (entry.group.position.distanceToSquared(entry.basePosition) < 1.5) continue;
      const g = new THREE.BufferGeometry().setFromPoints([
        entry.basePosition.clone(),
        entry.group.position.clone(),
      ]);
      const line = new THREE.Line(g, lineMat.clone());
      line.computeLineDistances();
      runtime.explodeGroup.add(line);
    }
    lineMat.dispose();
  }

  // Animated 3D print-head nozzle cursor in Print Plate Layers mode
  if (props.mode !== "plate" || !props.playPlatePrint || layerY === null) {
    clearGroup(runtime.nozzleGroup);
  } else if (runtime.nozzleGroup.children.length === 0) {
    const cone = new THREE.Mesh(
      new THREE.ConeGeometry(2.6, 6.2, 24),
      new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.88, roughness: 0.2 }),
    );
    cone.rotation.x = Math.PI;
    cone.position.y = 3.2;
    const block = new THREE.Mesh(
      new THREE.BoxGeometry(10.5, 5.5, 10.5),
      new THREE.MeshStandardMaterial({ color: 0xf97316, metalness: 0.35, roughness: 0.32 }),
    );
    block.position.y = 9.0;
    const heatsink = new THREE.Mesh(
      new THREE.CylinderGeometry(4.2, 4.2, 9.0, 20),
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.85, roughness: 0.24 }),
    );
    heatsink.position.y = 16.2;
    const tipGlow = new THREE.Mesh(
      new THREE.SphereGeometry(1.35, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, depthTest: false }),
    );
    tipGlow.position.y = 0.25;
    tipGlow.renderOrder = 26;
    const targetRing = new THREE.Mesh(
      new THREE.RingGeometry(2.8, 4.4, 28),
      new THREE.MeshBasicMaterial({
        color: 0xf97316,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.92,
        depthTest: false,
      }),
    );
    targetRing.rotation.x = -Math.PI / 2;
    targetRing.position.y = 0.3;
    targetRing.renderOrder = 25;
    const head = new THREE.Group();
    head.add(cone, block, heatsink, tipGlow, targetRing);
    head.renderOrder = 25;
    runtime.nozzleGroup.add(head);
    // Tilt plate camera gently into a 3/4 slicer angle when Play Print begins so nozzle & walls read in 3D.
    if (runtime.camera.position.z < 55) {
      const dist = Math.max(180, runtime.assemblyRadius * 2.35);
      runtime.camera.position.set(
        runtime.assemblyCenter.x + dist * 0.45,
        dist * 0.82,
        runtime.assemblyCenter.z + dist * 0.72,
      );
      runtime.controls.target.copy(runtime.assemblyCenter);
      runtime.controls.update();
    }
  }
}

function resolveEffectiveAnalysisMode(props: Build3DViewportProps): Build3DAnalysisMode {
  if (props.analysisMode && props.analysisMode !== "none") return props.analysisMode;
  return props.stressOverlay ? "stress" : "none";
}

function syncTransformGizmo(runtime: ThreeRuntime, props: Build3DViewportProps): void {
  const gizmoMode = props.gizmoMode ?? "none";
  const allowGizmo =
    props.mode === "editor" &&
    props.toolMode === "select" &&
    gizmoMode !== "none" &&
    props.selectedPartId !== null;
  if (!allowGizmo) {
    runtime.transformControls.detach();
    runtime.transformControls.enabled = false;
    return;
  }
  const entry = runtime.entries.find((item) => item.part.id === props.selectedPartId);
  if (!entry || !entry.group.visible) {
    runtime.transformControls.detach();
    runtime.transformControls.enabled = false;
    return;
  }
  runtime.transformControls.setMode(gizmoMode);
  runtime.transformControls.enabled = true;
  if (runtime.transformControls.object !== entry.group) {
    runtime.transformControls.attach(entry.group);
  }
}

function updatePartTransforms(runtime: ThreeRuntime, props: Build3DViewportProps): boolean {
  const center = runtime.assemblyCenter;
  const axisVec = new THREE.Vector3();
  const pivotVec = new THREE.Vector3();
  const offsetVec = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const isAssemblyMode = props.mode === "assembly";
  const activeIds = props.assemblyActivePartIds;
  let needsAnimationFrame = false;

  for (const entry of runtime.entries) {
    const { part, group, basePosition, baseRotation } = entry;
    const isHidden = props.hiddenPartIds.has(part.id);
    group.visible = !isHidden;
    if (isHidden) continue;

    if (runtime.gizmoDragging && runtime.transformControls.object === group) {
      continue;
    }

    group.position.copy(basePosition);
    group.rotation.copy(baseRotation);

    if (props.explodeAmount > 0.01 && props.mode !== "plate" && props.mode !== "trays") {
      if (!entry.parentId) {
        offsetVec.subVectors(basePosition, center);
        if (offsetVec.lengthSq() > 0.01) {
          offsetVec.multiplyScalar(props.explodeAmount * 0.85);
          group.position.add(offsetVec);
        }
      }
    }

    if (isAssemblyMode && activeIds?.has(part.id) && !entry.parentId) {
      offsetVec.subVectors(basePosition, center);
      if (offsetVec.lengthSq() > 0.01) {
        offsetVec.normalize().multiplyScalar(10);
        group.position.add(offsetVec);
      }
    }

    if (part.motion && props.mode === "try") {
      const targetVal = props.motionValues[part.id] ?? 0;
      const currentVal = runtime.animatedMotion[part.id] ?? targetVal;
      if (Math.abs(targetVal - currentVal) > 0.002) {
        needsAnimationFrame = true;
      }
      const val = currentVal;

      if (part.motion.type === "slide") {
        axisVec.set(part.motion.axis[0], part.motion.axis[1], part.motion.axis[2]);
        if (axisVec.lengthSq() > 1e-6) {
          axisVec.normalize();
          group.position.addScaledVector(axisVec, val * part.motion.distance);
        }
      } else if (part.motion.type === "hinge") {
        const deg = part.motion.minDeg + val * (part.motion.maxDeg - part.motion.minDeg);
        const rad = (deg * Math.PI) / 180;
        axisVec.set(part.motion.axis[0], part.motion.axis[1], part.motion.axis[2]);
        if (axisVec.lengthSq() > 1e-6) {
          axisVec.normalize();
          const isLocalPivot = part.motion.pivotSpace === "local" || entry.parentId !== undefined;
          pivotVec.set(part.motion.pivot[0], part.motion.pivot[1], part.motion.pivot[2]);
          if (isLocalPivot) {
            pivotVec.add(basePosition);
          }
          offsetVec.subVectors(group.position, pivotVec);
          quat.setFromAxisAngle(axisVec, rad);
          offsetVec.applyQuaternion(quat);
          group.position.copy(pivotVec).add(offsetVec);
          group.quaternion.premultiply(quat);
        }
      } else if (part.motion.type === "spin") {
        const rpm = part.motion.rpm ?? 30;
        const spinning = props.playingMotion || (props.spinningPartIds?.has(part.id) ?? false);
        const angle = (spinning ? runtime.spinAngle * (rpm / 30) : 0) + val * Math.PI * 2;
        axisVec.set(part.motion.axis[0], part.motion.axis[1], part.motion.axis[2]);
        if (axisVec.lengthSq() > 1e-6) {
          axisVec.normalize();
          quat.setFromAxisAngle(axisVec, angle);
          group.quaternion.premultiply(quat);
        }
      }
    }
  }

  runtime.assemblyRoot?.updateMatrixWorld(true);
  return needsAnimationFrame;
}

function applyEntriesState(
  runtime: ThreeRuntime,
  props: Build3DViewportProps,
): {
  readonly stressSummary: PartStressSummary | null;
  readonly overhangSummary: OverhangSummary | null;
  readonly thicknessSummary: WallThicknessSummary | null;
  readonly needsAnimationFrame: boolean;
} {
  const hasHighlight = props.highlightedPartIds.size > 0;
  const analysisMode = resolveEffectiveAnalysisMode(props);

  const plateLayerActive =
    props.mode === "plate" &&
    props.plateLayerHeightMm !== null &&
    props.plateLayerHeightMm !== undefined;
  const sectionActive =
    (props.mode === "editor" && props.toolMode === "section") || plateLayerActive;
  runtime.renderer.localClippingEnabled = sectionActive;
  if (plateLayerActive) {
    runtime.clippingPlane.set(new THREE.Vector3(0, -1, 0), props.plateLayerHeightMm!);
  } else if (sectionActive) {
    const min = runtime.assemblyBox.min;
    const max = runtime.assemblyBox.max;
    const t = Math.min(1, Math.max(0, props.sectionPosition));
    if (props.sectionAxis === "x") {
      const cut = min.x + (max.x - min.x) * t;
      runtime.clippingPlane.set(new THREE.Vector3(-1, 0, 0), cut);
    } else if (props.sectionAxis === "y") {
      const cut = min.y + (max.y - min.y) * t;
      runtime.clippingPlane.set(new THREE.Vector3(0, -1, 0), cut);
    } else {
      const cut = min.z + (max.z - min.z) * t;
      runtime.clippingPlane.set(new THREE.Vector3(0, 0, -1), cut);
    }
  }

  let latestStressSummary: PartStressSummary | null = null;
  const overhangAccum = {
    overhangSum: 0,
    steepSum: 0,
    bedContact: 0,
    count: 0,
    needsSupports: false,
  };
  const thicknessAccum = {
    minThick: Infinity,
    medianSum: 0,
    thinSum: 0,
    count: 0,
    passed: true,
  };
  const isAssemblyMode = props.mode === "assembly";
  const completedIds = props.assemblyCompletedPartIds;
  const activeIds = props.assemblyActivePartIds;

  const needsAnimationFrame = updatePartTransforms(runtime, props);
  const floorY =
    props.mode === "plate"
      ? 0
      : Number.isFinite(runtime.assemblyBox.min.y)
        ? runtime.assemblyBox.min.y
        : 0;

  if (analysisMode !== "none") {
    runtime.hemi.intensity = 0.72;
  } else {
    runtime.hemi.intensity = props.mode === "try" ? 1.05 : props.mode === "trays" ? 1.35 : 0.72;
  }

  const worstClearanceByPart = new Map<string, string>();
  if (analysisMode === "clearance" && props.clearanceReport) {
    const severityOrder = ["interference", "fused", "tight", "running", "loose"];
    for (const pair of props.clearanceReport.pairs) {
      for (const pid of pair.partIds) {
        const cur = worstClearanceByPart.get(pid);
        if (!cur || severityOrder.indexOf(pair.classification) < severityOrder.indexOf(cur)) {
          worstClearanceByPart.set(pid, pair.classification);
        }
      }
    }
  }

  const clayMode =
    props.studioPreset === "clay" &&
    (props.mode === "editor" || props.mode === "try") &&
    analysisMode === "none";

  // Step 2: update materials, decals, dynamic OLED displays, edges, analysis heatmaps, and assembly step visibility.
  for (const entry of runtime.entries) {
    const { part, group, mesh, edges, decal, baseMaterial } = entry;
    if (!group.visible) continue;

    const isPoweredOff = props.poweredOffPartIds?.has(part.id) ?? false;
    if (part.display && entry.displayCanvas && entry.displayTexture) {
      const dialDelta = props.motionValues[part.id] ?? 0;
      const dispKey = `${isPoweredOff ? 0 : 1}:${dialDelta.toFixed(2)}`;
      if (runtime.displayStateByPartId.get(part.id) !== dispKey) {
        runtime.displayStateByPartId.set(part.id, dispKey);
        drawDisplayCanvas(entry.displayCanvas, part.display, {
          powered: !isPoweredOff,
          dialDelta,
        });
        entry.displayTexture.needsUpdate = true;
      }
    }

    const isSelected = props.selectedPartId === part.id;
    const isStepHighlighted =
      props.highlightedPartIds.has(part.id) ||
      (isAssemblyMode && (activeIds?.has(part.id) ?? false));
    const isFutureAssemblyPart =
      isAssemblyMode &&
      completedIds !== undefined &&
      activeIds !== undefined &&
      !completedIds.has(part.id) &&
      !activeIds.has(part.id);

    const mat = mesh.material as THREE.MeshStandardMaterial;
    mat.wireframe = props.wireframe;
    mat.clippingPlanes = sectionActive ? [runtime.clippingPlane] : [];
    mat.side = sectionActive ? THREE.FrontSide : THREE.FrontSide;

    const isThicknessFabricated =
      analysisMode !== "thickness" ||
      props.stressPartId !== null ||
      (part.fabrication !== "hardware" &&
        part.fabrication !== "decal" &&
        part.material !== "glass");

    const isAnalysisTarget =
      analysisMode !== "none" &&
      (props.stressPartId === null || props.stressPartId === part.id) &&
      isThicknessFabricated;

    const dimmed =
      isFutureAssemblyPart ||
      (hasHighlight && !isStepHighlighted) ||
      (analysisMode !== "none" && props.stressPartId !== null);

    if (decal) {
      decal.visible =
        !isFutureAssemblyPart &&
        !props.xray &&
        !props.wireframe &&
        !dimmed &&
        !clayMode &&
        analysisMode === "none";
      const decalMat = decal.material as THREE.MeshBasicMaterial;
      decalMat.clippingPlanes = sectionActive ? [runtime.clippingPlane] : [];
    }

    if (isAnalysisTarget && analysisMode === "clearance") {
      if (mat.vertexColors) {
        mat.vertexColors = false;
        mat.needsUpdate = true;
      }
      const cls = worstClearanceByPart.get(part.id);
      const clrHex =
        cls === "interference"
          ? 0xef4444
          : cls === "fused"
            ? 0xf97316
            : cls === "tight"
              ? 0xeab308
              : cls === "running"
                ? 0x22c55e
                : 0x475569;
      mat.color.setHex(clrHex);
      mat.emissive.setHex(0x000000);
      mat.emissiveIntensity = 1;
      mat.transparent = part.material === "glass";
      mat.opacity = part.material === "glass" ? 0.14 : 1;
      mat.depthWrite = part.material !== "glass";
    } else if (isAnalysisTarget && analysisMode === "stress") {
      const summary = applyVertexStressHeatmap(
        mesh.geometry,
        part,
        props.stressLoadNewtons,
        props.stressDirection,
      );
      if (!latestStressSummary || summary.maxStressMpa > latestStressSummary.maxStressMpa) {
        latestStressSummary = summary;
      }
      mat.vertexColors = true;
      mat.color.setHex(0xffffff);
      mat.emissive.setHex(0x000000);
      mat.transparent = false;
      mat.opacity = 1;
      mat.depthWrite = true;
      mat.needsUpdate = true;
    } else if (isAnalysisTarget && analysisMode === "overhang") {
      const summary = applyOverhangHeatmap(mesh, floorY, 45);
      overhangAccum.overhangSum += summary.overhangPercent;
      overhangAccum.steepSum += summary.steepOverhangPercent;
      overhangAccum.bedContact += summary.bedContactAreaMm2;
      overhangAccum.count += 1;
      if (summary.needsSupports) overhangAccum.needsSupports = true;

      mat.vertexColors = true;
      mat.color.setHex(0xffffff);
      mat.emissive.setHex(0x000000);
      mat.transparent = false;
      mat.opacity = 1;
      mat.depthWrite = true;
      mat.needsUpdate = true;
    } else if (isAnalysisTarget && analysisMode === "thickness") {
      const summary = applyWallThicknessHeatmap(mesh, 1.2);
      if (summary.minThicknessMm < thicknessAccum.minThick) {
        thicknessAccum.minThick = summary.minThicknessMm;
      }
      thicknessAccum.medianSum += summary.medianThicknessMm;
      thicknessAccum.thinSum += summary.thinAreaPercent;
      thicknessAccum.count += 1;
      if (!summary.passed) thicknessAccum.passed = false;

      mat.vertexColors = true;
      mat.color.setHex(0xffffff);
      mat.emissive.setHex(0x000000);
      mat.emissiveIntensity = 1;
      mat.transparent = false;
      mat.opacity = 1;
      mat.depthWrite = true;
      mat.needsUpdate = true;
    } else {
      if (mat.vertexColors) {
        mat.vertexColors = false;
        mat.needsUpdate = true;
      }
      if (clayMode) {
        mat.color.setHex(0xd4d8df);
        mat.roughness = 0.72;
        mat.metalness = 0.04;
      } else {
        mat.color.copy(baseMaterial.color);
        mat.roughness = baseMaterial.roughness;
        mat.metalness = baseMaterial.metalness;
      }
      if (isSelected) {
        mat.emissive.setHex(0x3b2416);
        mat.emissiveIntensity = 1;
      } else if (isStepHighlighted) {
        mat.emissive.setHex(0x16323b);
        mat.emissiveIntensity = 1;
      } else if (part.emissive && !clayMode && !isPoweredOff) {
        mat.emissive.set(part.emissive);
        mat.emissiveIntensity = part.emissiveIntensity ?? 1.8;
      } else {
        mat.emissive.setHex(0x000000);
        mat.emissiveIntensity = 1;
      }
      const baseOpacity =
        part.material === "glass" ? Math.min(part.opacity ?? 0.14, 0.14) : (part.opacity ?? 1);
      const targetOpacity = props.xray
        ? Math.min(baseOpacity, 0.24)
        : isFutureAssemblyPart
          ? 0.1
          : dimmed
            ? Math.min(baseOpacity, 0.18)
            : baseOpacity;
      mat.transparent = targetOpacity < 0.99;
      mat.opacity = targetOpacity;
      mat.depthWrite = targetOpacity >= 0.95;
    }

    const edgeMat = edges.material as THREE.LineBasicMaterial;
    edgeMat.clippingPlanes = sectionActive ? [runtime.clippingPlane] : [];
    const showEdges =
      isSelected ||
      isStepHighlighted ||
      props.mode === "editor" ||
      props.mode === "plate" ||
      props.mode === "assembly";
    edges.visible = showEdges && !isFutureAssemblyPart;
    if (isSelected) {
      edgeMat.color.setHex(0xf97316);
      edgeMat.opacity = 0.95;
    } else if (isStepHighlighted) {
      edgeMat.color.setHex(0x38bdf8);
      edgeMat.opacity = 0.92;
    } else {
      edgeMat.color.setHex(0x111316);
      edgeMat.opacity = props.wireframe ? 0.14 : 0.32;
    }
  }

  syncTransformGizmo(runtime, props);
  rebuildOverlays(runtime, props, floorY, analysisMode, sectionActive);

  const overhangSummary: OverhangSummary | null =
    overhangAccum.count > 0
      ? {
          overhangPercent: Number((overhangAccum.overhangSum / overhangAccum.count).toFixed(1)),
          steepOverhangPercent: Number((overhangAccum.steepSum / overhangAccum.count).toFixed(1)),
          bedContactAreaMm2: overhangAccum.bedContact,
          needsSupports: overhangAccum.needsSupports,
        }
      : null;

  const thicknessSummary: WallThicknessSummary | null =
    thicknessAccum.count > 0
      ? {
          minThicknessMm: Number(
            (Number.isFinite(thicknessAccum.minThick) ? thicknessAccum.minThick : 0).toFixed(2),
          ),
          medianThicknessMm: Number((thicknessAccum.medianSum / thicknessAccum.count).toFixed(2)),
          thinAreaPercent: Number((thicknessAccum.thinSum / thicknessAccum.count).toFixed(1)),
          passed: thicknessAccum.passed,
        }
      : null;

  return {
    stressSummary: latestStressSummary,
    overhangSummary,
    thicknessSummary,
    needsAnimationFrame,
  };
}

function createStudioPostprocessing(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  width: number,
  height: number,
): {
  readonly composer: EffectComposer | null;
  readonly gtaoPass: GTAOPass | null;
  readonly bloomPass: UnrealBloomPass | null;
} {
  if (!renderer.capabilities.isWebGL2) {
    return { composer: null, gtaoPass: null, bloomPass: null };
  }
  try {
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    // Explicit WebGL2 4x MSAA HalfFloat render target preserves razor-sharp diagonal edges with GTAO + Bloom!
    const msaaTarget = new THREE.WebGLRenderTarget(
      Math.max(1, Math.floor(width * pixelRatio)),
      Math.max(1, Math.floor(height * pixelRatio)),
      {
        samples: 4,
        type: THREE.HalfFloatType,
      },
    );
    const composer = new EffectComposer(renderer, msaaTarget);
    composer.setPixelRatio(pixelRatio);
    composer.setSize(width, height);
    composer.addPass(new RenderPass(scene, camera));

    const gtaoPass = new GTAOPass(scene, camera, width, height);
    gtaoPass.output = GTAOPass.OUTPUT.Default;
    gtaoPass.blendIntensity = 0.56;
    gtaoPass.updateGtaoMaterial({
      radius: 14,
      distanceExponent: 1.5,
      thickness: 1.0,
      distanceFallOff: 0.9,
      scale: 1.0,
      samples: 12,
    });
    gtaoPass.updatePdMaterial({
      lumaPhi: 10,
      depthPhi: 2,
      normalPhi: 3,
      radius: 5,
      radiusExponent: 1,
      rings: 2,
      samples: 12,
    });
    composer.addPass(gtaoPass);

    // Ultra-selective bloom threshold (3.6) prevents metallic specular smears while preserving pinpoint HDR LED glow.
    const bloomPass = new UnrealBloomPass(new THREE.Vector2(width, height), 0.11, 0.22, 3.6);
    composer.addPass(bloomPass);
    composer.addPass(new OutputPass());
    return { composer, gtaoPass, bloomPass };
  } catch {
    return { composer: null, gtaoPass: null, bloomPass: null };
  }
}

function syncViewCubeDom(cubeEl: HTMLDivElement | null, camera: THREE.PerspectiveCamera): void {
  if (!cubeEl) return;
  const mat = new THREE.Matrix4().extractRotation(camera.matrixWorldInverse);
  const e = mat.elements;
  // Negate Y rows/cols to bridge Three.js Y-up to CSS Y-down 3D space.
  cubeEl.style.transform = `matrix3d(${e[0]},${-e[1]},${e[2]},0,${-e[4]},${e[5]},${-e[6]},0,${e[8]},${-e[9]},${e[10]},0,0,0,0,1)`;
}

export function Build3DViewport(props: Build3DViewportProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const runtimeRef = useRef<ThreeRuntime | null>(null);
  const latestPropsRef = useRef(props);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes latest props to a ref read by Three.js RAF and DOM pointer handlers
  useLayoutEffect(() => {
    latestPropsRef.current = props;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the imperative Three.js WebGLRenderer, IBL environment, OrbitControls, TransformControls, and pointer interaction lifecycle
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, stencil: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b0d10);

    const envRenderTarget = createStudioSoftboxEnv(renderer);
    scene.environment = envRenderTarget.texture;
    scene.environmentIntensity = 0.92;

    const camera = new THREE.PerspectiveCamera(36, width / height, 0.5, 4000);
    camera.position.set(160, 125, 195);

    const { composer, gtaoPass, bloomPass } = createStudioPostprocessing(
      renderer,
      scene,
      camera,
      width,
      height,
    );

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.maxDistance = 1600;
    controls.minDistance = 20;

    const transformControls = new TransformControls(camera, renderer.domElement);
    transformControls.setTranslationSnap(0.5);
    transformControls.setRotationSnap(5 * (Math.PI / 180));
    transformControls.setSize(0.75);
    transformControls.enabled = false;
    scene.add(transformControls.getHelper());

    const hemi = new THREE.HemisphereLight(0xf8fafc, 0x1e242b, 0.72);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff8ef, 1.42);
    keyLight.position.set(140, 220, 160);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.width = 2048;
    keyLight.shadow.mapSize.height = 2048;
    keyLight.shadow.bias = -0.00025;
    keyLight.shadow.normalBias = 0.24;
    keyLight.shadow.camera.near = 10;
    keyLight.shadow.camera.far = 700;
    keyLight.shadow.camera.left = -200;
    keyLight.shadow.camera.right = 200;
    keyLight.shadow.camera.top = 200;
    keyLight.shadow.camera.bottom = -200;
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xcbe8ff, 0.5);
    fillLight.position.set(-160, 95, -130);
    scene.add(fillLight);

    const rimLight = new THREE.DirectionalLight(0xfff1dc, 0.35);
    rimLight.position.set(0, 140, -190);
    scene.add(rimLight);

    const grid = new THREE.GridHelper(360, 36, 0x4b5563, 0x1c2128);
    grid.position.y = -0.04;
    const shadowFloor = new THREE.Mesh(
      new THREE.PlaneGeometry(600, 600),
      new THREE.ShadowMaterial({ opacity: 0.28 }),
    );
    shadowFloor.rotation.x = -Math.PI / 2;
    shadowFloor.position.y = -0.02;
    shadowFloor.receiveShadow = true;

    const guides = new THREE.Group();
    guides.add(grid, shadowFloor);
    scene.add(guides);

    const axisMat = new THREE.LineBasicMaterial({
      color: 0xe26735,
      transparent: true,
      opacity: 0.35,
    });
    const xLine = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-180, 0, 0),
        new THREE.Vector3(180, 0, 0),
      ]),
      axisMat,
    );
    const zLine = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0, 0, -180),
        new THREE.Vector3(0, 0, 180),
      ]),
      axisMat,
    );
    guides.add(xLine, zLine);

    const measureGroup = new THREE.Group();
    const pinGroup = new THREE.Group();
    const plateGroup = new THREE.Group();
    const layerContourGroup = new THREE.Group();
    const compareGroup = new THREE.Group();
    const supportGroup = new THREE.Group();
    const sectionCapGroup = new THREE.Group();
    const collisionGroup = new THREE.Group();
    const comGroup = new THREE.Group();
    const clearanceGroup = new THREE.Group();
    const explodeGroup = new THREE.Group();
    const nozzleGroup = new THREE.Group();
    scene.add(
      measureGroup,
      pinGroup,
      plateGroup,
      layerContourGroup,
      compareGroup,
      supportGroup,
      sectionCapGroup,
      collisionGroup,
      comGroup,
      clearanceGroup,
      explodeGroup,
      nozzleGroup,
    );

    const worldAnchorScratch = new THREE.Vector3();

    const shouldUseComposer = (currentProps: Build3DViewportProps): boolean => {
      if (!composer || !gtaoPass) return false;
      if (currentProps.enableAo === false) return false;
      if (currentProps.wireframe || currentProps.xray) return false;
      if (resolveEffectiveAnalysisMode(currentProps) !== "none") return false;
      if (currentProps.mode === "plate" || currentProps.mode === "trays") return false;
      if (currentProps.mode === "editor" && currentProps.toolMode === "section") return false;
      return true;
    };

    const renderFrame = (currentProps: Build3DViewportProps, forcePathTrace = false): number => {
      if (currentProps.pathTrace && runtime.pathTracer) {
        const res = runtime.pathTracer.renderSample(forcePathTrace);
        if (res.samples !== runtime.lastReportedSamples) {
          runtime.lastReportedSamples = res.samples;
          currentProps.onPathTraceSamples?.(res.samples, runtime.pathTracer.getMaxSamples());
        }
        return res.durationMs;
      }
      if (bloomPass) {
        // Restrict HDR bloom to dark Editor/Assembly backdrops so light Studio/Workbench sweeps stay crisp and fog-free.
        bloomPass.enabled = currentProps.mode === "editor" || currentProps.mode === "assembly";
      }
      if (shouldUseComposer(currentProps) && composer) {
        composer.render();
      } else {
        renderer.render(scene, camera);
      }
      return 0;
    };

    const runtime: ThreeRuntime = {
      guides,
      shadowFloor,
      keyLight,
      hemi,
      envRenderTarget,
      envPreset: "studio",
      labels: [],
      renderer,
      composer,
      gtaoPass,
      bloomPass,
      scene,
      camera,
      controls,
      transformControls,
      clippingPlane: new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0),
      measureGroup,
      pinGroup,
      plateGroup,
      layerContourGroup,
      compareGroup,
      supportGroup,
      sectionCapGroup,
      collisionGroup,
      comGroup,
      clearanceGroup,
      explodeGroup,
      nozzleGroup,
      assemblyRoot: null,
      entries: [],
      displayStateByPartId: new Map(),
      pathTracer: null,
      pathTraceKey: null,
      pathTraceGeneration: 0,
      lastReportedSamples: -1,
      pathTraceYieldTimer: null,
      layerToolpathPoints: [],
      nozzleProgress: 0,
      sectionGeneration: 0,
      sectionManifoldActive: false,
      lastSectionKey: null,
      layerContourGeneration: 0,
      lastLayerContourKey: null,
      assemblyBox: new THREE.Box3(),
      assemblyCenter: new THREE.Vector3(0, 40, 0),
      assemblyRadius: 80,
      animatedMotion: {},
      spinAngle: 0,
      rafId: null,
      lastFrameMs: performance.now(),
      playing: false,
      hasActiveSpinners: false,
      gizmoDragging: false,
      cameraInitializedKey: null,
      disposed: false,
      measureAnchor: null,
      requestRender: () => {
        if (runtime.disposed || runtime.rafId !== null) return;
        runtime.lastFrameMs = performance.now();
        const tick = (now: number) => {
          runtime.rafId = null;
          if (runtime.disposed) return;
          const dt = Math.min(0.08, Math.max(0.001, (now - runtime.lastFrameMs) / 1000));
          runtime.lastFrameMs = now;
          const currentProps = latestPropsRef.current;
          const turntableOn =
            Boolean(currentProps.turntable) &&
            (currentProps.mode === "editor" || currentProps.mode === "try");
          controls.autoRotate = turntableOn;
          controls.autoRotateSpeed = 1.65;
          const needsDamp = controls.update();

          let motionMoving = false;
          const lerpAlpha = 1 - Math.exp(-15 * dt);
          for (const entry of runtime.entries) {
            if (!entry.part.motion) continue;
            const id = entry.part.id;
            const target = currentProps.motionValues[id] ?? 0;
            const cur = runtime.animatedMotion[id] ?? target;
            const diff = target - cur;
            if (Math.abs(diff) > 0.002) {
              runtime.animatedMotion[id] = cur + diff * lerpAlpha;
              motionMoving = true;
            } else {
              runtime.animatedMotion[id] = target;
            }
          }

          const spinningNow =
            currentProps.mode === "try" && (runtime.playing || runtime.hasActiveSpinners);
          if (spinningNow) {
            runtime.spinAngle += dt * Math.PI;
          }

          if (spinningNow || motionMoving) {
            updatePartTransforms(runtime, currentProps);
          }

          const nozzleMoving =
            currentProps.mode === "plate" &&
            Boolean(currentProps.playPlatePrint) &&
            runtime.layerToolpathPoints.length > 1 &&
            runtime.nozzleGroup.children.length > 0;
          if (nozzleMoving) {
            const pts = runtime.layerToolpathPoints;
            runtime.nozzleProgress = (runtime.nozzleProgress + dt * 28) % (pts.length - 1);
            const idx0 = Math.floor(runtime.nozzleProgress);
            const frac = runtime.nozzleProgress - idx0;
            const a = pts[idx0]!;
            const b = pts[(idx0 + 1) % pts.length]!;
            const head = runtime.nozzleGroup.children[0]!;
            head.position.set(
              a[0] + (b[0] - a[0]) * frac,
              a[1] + (b[1] - a[1]) * frac,
              a[2] + (b[2] - a[2]) * frac,
            );
          }

          if (needsDamp && runtime.pathTracer) {
            runtime.pathTracer.syncCamera();
          }

          const frameDurationMs = renderFrame(currentProps);
          syncViewCubeDom(
            container.querySelector<HTMLDivElement>("[data-build3d-viewcube]"),
            camera,
          );

          const viewW = renderer.domElement.clientWidth;
          const viewH = renderer.domElement.clientHeight;
          const occupied: { x: number; y: number }[] = [];
          const analysisActive = resolveEffectiveAnalysisMode(currentProps) !== "none";

          for (const item of runtime.labels) {
            const { element, entry } = item;
            if (entry) {
              worldAnchorScratch.copy(entry.calloutLocalAnchor);
              entry.group.localToWorld(worldAnchorScratch);
            } else {
              worldAnchorScratch.copy(item.anchor);
            }
            const point = worldAnchorScratch.clone().project(camera);
            const px = ((point.x + 1) * viewW) / 2;
            const py = ((1 - point.y) * viewH) / 2;
            let x = px;
            let y = py;
            if (entry) {
              const side = px < viewW / 2 ? -1 : 1;
              x = Math.max(74, Math.min(viewW - 74, px + side * 96));
              y -= 30;
            }
            while (
              occupied.some(
                (other) => Math.abs(other.x - x) < (entry ? 124 : 84) && Math.abs(other.y - y) < 28,
              )
            ) {
              y += 29;
            }
            element.hidden =
              entry?.group.visible === false ||
              Math.abs(point.z) > 1 ||
              px < 0 ||
              px > viewW ||
              y < 14 ||
              y > viewH - 14 ||
              (entry !== undefined && analysisActive);
            if (!element.hidden) {
              if (entry && element.firstElementChild instanceof HTMLElement) {
                const line = element.firstElementChild;
                const dy = py - y;
                line.style.width = `${Math.hypot(px - x, dy)}px`;
                line.style.transform = `rotate(${Math.atan2(dy, px - x)}rad)`;
              }
              occupied.push({ x, y });
              element.style.transform = `translate(${x}px,${y}px) translate(-50%,-50%)`;
            }
          }

          const pathTracingMore =
            Boolean(currentProps.pathTrace) &&
            runtime.pathTracer !== null &&
            !runtime.pathTracer.isConverged();

          if (spinningNow || motionMoving || needsDamp || turntableOn || nozzleMoving) {
            runtime.rafId = requestAnimationFrame(tick);
          } else if (pathTracingMore) {
            if (frameDurationMs > 32) {
              if (runtime.pathTraceYieldTimer === null) {
                runtime.pathTraceYieldTimer = window.setTimeout(() => {
                  runtime.pathTraceYieldTimer = null;
                  runtime.requestRender();
                }, 18);
              }
            } else {
              runtime.rafId = requestAnimationFrame(tick);
            }
          }
        };
        runtime.rafId = requestAnimationFrame(tick);
      },
    };

    const handleTransformDraggingChanged = (event: { readonly value: unknown }) => {
      const dragging = Boolean(event.value);
      runtime.gizmoDragging = dragging;
      controls.enabled = !dragging;
      if (!dragging) {
        const obj = transformControls.object;
        if (obj && obj.name && latestPropsRef.current.onTransformPart) {
          latestPropsRef.current.onTransformPart(obj.name, {
            position: [
              Number(obj.position.x.toFixed(1)),
              Number(obj.position.y.toFixed(1)),
              Number(obj.position.z.toFixed(1)),
            ],
            rotation: [
              Math.round(obj.rotation.x * RAD_TO_DEG),
              Math.round(obj.rotation.y * RAD_TO_DEG),
              Math.round(obj.rotation.z * RAD_TO_DEG),
            ],
          });
        }
      }
      runtime.requestRender();
    };
    transformControls.addEventListener("dragging-changed", handleTransformDraggingChanged);
    transformControls.addEventListener("change", runtime.requestRender);

    if (latestPropsRef.current.viewportHandleRef) {
      latestPropsRef.current.viewportHandleRef.current = {
        capturePngBlob: (captureOpts) =>
          new Promise<Blob | null>((resolve) => {
            if (runtime.disposed) {
              resolve(null);
              return;
            }
            const clean = captureOpts?.studioClean === true;
            const prevGuides = guides.visible;
            if (clean) guides.visible = false;
            renderFrame(latestPropsRef.current, true);
            renderer.domElement.toBlob((blob) => {
              if (clean) {
                guides.visible = prevGuides;
                runtime.requestRender();
              }
              resolve(blob);
            }, "image/png");
          }),
      };
    }

    const stopResize = observeResize(container, () => {
      if (runtime.disposed) return;
      const w = Math.max(container.clientWidth, 1);
      const h = Math.max(container.clientHeight, 1);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      composer?.setSize(w, h);
      runtime.pathTracer?.resize(w, h);
      runtime.requestRender();
    });
    const handleControlsChange = () => {
      if (runtime.pathTracer) runtime.pathTracer.syncCamera();
      runtime.requestRender();
    };
    controls.addEventListener("change", handleControlsChange);

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downX = 0;
    let downY = 0;
    let draggingMotionPartId: string | null = null;
    let draggingMotionType: "slide" | "hinge" | "spin" | null = null;
    let draggingMotionStartVal = 0;
    let dragScreenDir = new THREE.Vector2(1, 0);

    const raycastHit = (event: PointerEvent): THREE.Intersection | null => {
      if (!runtime.assemblyRoot) return null;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const meshes: THREE.Object3D[] = [];
      if (runtime.sectionManifoldActive) {
        runtime.sectionCapGroup.traverse((obj) => {
          if (obj instanceof THREE.Mesh) meshes.push(obj);
        });
      }
      for (const entry of runtime.entries) {
        if (entry.group.visible && entry.mesh.visible) meshes.push(entry.mesh);
      }
      return raycaster.intersectObjects(meshes, false)[0] ?? null;
    };

    const findMovableEntry = (partId: string | null): BuiltPartEntry | null => {
      if (!partId) return null;
      let cur = runtime.entries.find((item) => item.part.id === partId) ?? null;
      while (cur && !cur.part.motion && cur.parentId) {
        cur = runtime.entries.find((item) => item.part.id === cur!.parentId) ?? null;
      }
      return cur?.part.motion ? cur : null;
    };

    const handlePointerDown = (event: PointerEvent) => {
      if (runtime.gizmoDragging) return;
      downX = event.clientX;
      downY = event.clientY;
      const currentProps = latestPropsRef.current;
      if (currentProps.mode === "try" && event.button === 0) {
        const hit = raycastHit(event);
        const partId =
          hit && typeof hit.object.userData?.partId === "string"
            ? (hit.object.userData.partId as string)
            : null;
        const entry = findMovableEntry(partId);
        if (entry?.part.motion && hit) {
          draggingMotionPartId = entry.part.id;
          draggingMotionType = entry.part.motion.type;
          draggingMotionStartVal = currentProps.motionValues[entry.part.id] ?? 0;
          controls.enabled = false;

          if (entry.part.motion.type === "hinge") {
            const axis = new THREE.Vector3(...entry.part.motion.axis).normalize();
            const isLocal =
              entry.part.motion.pivotSpace === "local" || entry.parentId !== undefined;
            const pivotWorld = new THREE.Vector3(...entry.part.motion.pivot);
            if (isLocal) {
              pivotWorld.add(entry.basePosition);
              if (entry.group.parent) entry.group.parent.localToWorld(pivotWorld);
            }
            const lever = hit.point.clone().sub(pivotWorld);
            const tangent = new THREE.Vector3().crossVectors(axis, lever);
            if (entry.part.motion.maxDeg < entry.part.motion.minDeg) tangent.negate();
            if (tangent.lengthSq() > 1e-4) {
              tangent.normalize().multiplyScalar(10);
              const p0 = hit.point.clone().project(camera);
              const p1 = hit.point.clone().add(tangent).project(camera);
              dragScreenDir.set(p1.x - p0.x, -(p1.y - p0.y));
              if (dragScreenDir.lengthSq() > 1e-6) {
                dragScreenDir.normalize();
              } else {
                dragScreenDir.set(1, 0);
              }
            }
          }

          if (entry.part.motion.type === "slide") {
            currentProps.onSetMotionValue(entry.part.id, 1);
          }
        }
      }
    };

    const handlePointerMove = (event: PointerEvent) => {
      if (!draggingMotionPartId || !draggingMotionType) return;
      const dx = event.clientX - downX;
      const dy = event.clientY - downY;
      if (Math.hypot(dx, dy) <= 5) return;
      if (draggingMotionType === "hinge") {
        const projected = dx * dragScreenDir.x + dy * dragScreenDir.y;
        const nextVal = Math.min(1, Math.max(0, draggingMotionStartVal + projected / 140));
        latestPropsRef.current.onSetMotionValue(draggingMotionPartId, nextVal);
      } else if (draggingMotionType === "spin") {
        const delta = (dx - dy) / 180;
        latestPropsRef.current.onSetMotionValue(
          draggingMotionPartId,
          draggingMotionStartVal + delta,
        );
      }
    };

    const handlePointerUp = (event: PointerEvent) => {
      if (runtime.gizmoDragging) return;
      const currentProps = latestPropsRef.current;
      if (draggingMotionPartId) {
        const entry = runtime.entries.find((item) => item.part.id === draggingMotionPartId);
        if (entry?.part.motion?.type === "slide") {
          currentProps.onTriggerPartMotion(draggingMotionPartId);
        } else if (Math.hypot(event.clientX - downX, event.clientY - downY) <= 5) {
          currentProps.onTriggerPartMotion(draggingMotionPartId);
        }
        draggingMotionPartId = null;
        draggingMotionType = null;
        controls.enabled = true;
        return;
      }

      if (event.target !== renderer.domElement) return;
      const moved = Math.hypot(event.clientX - downX, event.clientY - downY);
      if (moved > 5) return;
      const hit = raycastHit(event);
      const partId =
        hit && typeof hit.object.userData?.partId === "string"
          ? (hit.object.userData.partId as string)
          : null;

      if (currentProps.mode === "editor" && currentProps.toolMode === "measure") {
        if (!hit) {
          runtime.measureAnchor = null;
          currentProps.onMeasurementChange(null);
          return;
        }
        // Precision CAD snap: snap within 3.5 mm to nearest mesh vertex, edge midpoint, or cylindrical part axis!
        let snapped = hit.point.clone();
        let snapLabel: string | undefined;
        if (hit.object instanceof THREE.Mesh && hit.face) {
          const posAttr = hit.object.geometry.getAttribute("position");
          if (posAttr) {
            const vA = new THREE.Vector3()
              .fromBufferAttribute(posAttr, hit.face.a)
              .applyMatrix4(hit.object.matrixWorld);
            const vB = new THREE.Vector3()
              .fromBufferAttribute(posAttr, hit.face.b)
              .applyMatrix4(hit.object.matrixWorld);
            const vC = new THREE.Vector3()
              .fromBufferAttribute(posAttr, hit.face.c)
              .applyMatrix4(hit.object.matrixWorld);
            const mAB = vA.clone().add(vB).multiplyScalar(0.5);
            const mBC = vB.clone().add(vC).multiplyScalar(0.5);
            const mCA = vC.clone().add(vA).multiplyScalar(0.5);
            let bestDist = 3.5;
            for (const [cand, lbl] of [
              [vA, "Vertex"],
              [vB, "Vertex"],
              [vC, "Vertex"],
              [mAB, "Midpoint"],
              [mBC, "Midpoint"],
              [mCA, "Midpoint"],
            ] as const) {
              const d = hit.point.distanceTo(cand);
              if (d < bestDist) {
                bestDist = d;
                snapped = cand.clone();
                snapLabel = lbl;
              }
            }
          }
          const hitEntry = partId ? runtime.entries.find((e) => e.part.id === partId) : null;
          if (
            hitEntry &&
            Math.abs(hitEntry.part.size[0] - hitEntry.part.size[1]) < 0.8 &&
            hitEntry.part.size[0] <= 34
          ) {
            const worldCenter = hitEntry.group.getWorldPosition(new THREE.Vector3());
            if (hit.point.distanceTo(worldCenter) < hitEntry.part.size[0] * 0.55) {
              snapped = worldCenter;
              snapLabel = `Center Ø${hitEntry.part.size[0].toFixed(1)}mm`;
            }
          }
        }
        if (!runtime.measureAnchor) {
          runtime.measureAnchor = snapped.clone();
          const pt: readonly [number, number, number] = [snapped.x, snapped.y, snapped.z];
          currentProps.onMeasurementChange({
            p1: pt,
            p2: pt,
            distanceMm: 0,
            dx: 0,
            dy: 0,
            dz: 0,
            snapLabel,
          });
        } else {
          const a = runtime.measureAnchor;
          const b = snapped;
          currentProps.onMeasurementChange({
            p1: [a.x, a.y, a.z],
            p2: [b.x, b.y, b.z],
            distanceMm: a.distanceTo(b),
            dx: Math.abs(b.x - a.x),
            dy: Math.abs(b.y - a.y),
            dz: Math.abs(b.z - a.z),
            snapLabel,
          });
          runtime.measureAnchor = null;
        }
        return;
      }

      if (currentProps.mode === "editor" && currentProps.toolMode === "change") {
        if (hit && partId) {
          const entry = runtime.entries.find((item) => item.part.id === partId);
          currentProps.onSelectPart(partId);
          currentProps.onChangePin({
            partId,
            partName: entry?.part.name ?? partId,
            pointMm: [
              Number(hit.point.x.toFixed(1)),
              Number(hit.point.y.toFixed(1)),
              Number(hit.point.z.toFixed(1)),
            ],
          });
        } else {
          currentProps.onChangePin(null);
        }
        return;
      }

      if (partId && currentProps.mode === "try") {
        const movable = findMovableEntry(partId);
        if (movable) {
          currentProps.onTriggerPartMotion(movable.part.id);
        }
      }
      currentProps.onSelectPart(partId);
    };

    renderer.domElement.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    runtimeRef.current = runtime;

    return () => {
      runtime.disposed = true;
      if (latestPropsRef.current.viewportHandleRef) {
        latestPropsRef.current.viewportHandleRef.current = null;
      }
      if (runtime.rafId !== null) cancelAnimationFrame(runtime.rafId);
      if (runtime.pathTraceYieldTimer !== null) {
        window.clearTimeout(runtime.pathTraceYieldTimer);
        runtime.pathTraceYieldTimer = null;
      }
      stopResize();
      controls.removeEventListener("change", handleControlsChange);
      transformControls.removeEventListener("dragging-changed", handleTransformDraggingChanged);
      transformControls.removeEventListener("change", runtime.requestRender);
      transformControls.detach();
      transformControls.dispose();
      renderer.domElement.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      if (runtime.pathTracer) {
        runtime.pathTracer.dispose();
        runtime.pathTracer = null;
      }
      if (runtime.assemblyRoot) {
        scene.remove(runtime.assemblyRoot);
        disposeObjectTree(runtime.assemblyRoot);
      }
      clearGroup(measureGroup);
      clearGroup(pinGroup);
      clearGroup(plateGroup);
      clearGroup(layerContourGroup);
      clearGroup(compareGroup);
      clearGroup(supportGroup);
      clearGroup(sectionCapGroup);
      clearGroup(collisionGroup);
      clearGroup(comGroup);
      clearGroup(clearanceGroup);
      clearGroup(explodeGroup);
      clearGroup(nozzleGroup);
      for (const label of runtime.labels) label.element.remove();
      disposeObjectTree(guides);
      runtime.envRenderTarget.dispose();
      gtaoPass?.dispose();
      bloomPass?.dispose();
      composer?.dispose();
      controls.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      runtimeRef.current = null;
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- rebuilds imperative Three.js scene graph when declarative spec or mode changes
  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!runtime || runtime.disposed) return;

    runtime.transformControls.detach();
    runtime.lastSectionKey = null;
    runtime.sectionManifoldActive = false;
    runtime.lastLayerContourKey = null;
    runtime.displayStateByPartId.clear();
    clearGroup(runtime.sectionCapGroup);
    clearGroup(runtime.layerContourGroup);
    if (runtime.assemblyRoot) {
      runtime.scene.remove(runtime.assemblyRoot);
      disposeObjectTree(runtime.assemblyRoot);
    }

    const { root, entries } = buildAssemblyScene(props.spec, props.compiledMeshes);
    runtime.assemblyRoot = root;
    runtime.entries = entries;
    runtime.scene.add(root);

    const trying = props.mode === "try";
    const trays = props.mode === "trays";
    const plate = props.mode === "plate";
    runtime.guides.visible = !trying && !trays && !plate;
    runtime.shadowFloor.visible = props.mode === "editor" || props.mode === "assembly";
    runtime.hemi.intensity = trying ? 1.15 : trays ? 1.35 : 0.76;
    runtime.scene.environmentIntensity = trying ? 1.05 : trays ? 0.9 : 0.92;

    for (const label of runtime.labels) label.element.remove();
    runtime.labels = [];
    const container = runtime.renderer.domElement.parentElement!;

    if (trays) {
      for (const { name, anchor } of addTrays(
        root,
        entries,
        props.spec,
        props.trayFallback ?? props.spec.title,
      )) {
        const element = document.createElement("span");
        element.className =
          "pointer-events-none absolute top-0 left-0 max-w-36 truncate rounded-md border border-white/25 bg-black/80 px-2 py-1 text-xs font-medium text-white shadow";
        element.textContent = name;
        container.append(element);
        runtime.labels.push({ element, anchor });
      }
    }

    if (trying) {
      const shownTypes = new Set<string>();
      const showAll = props.showAllCallouts === true;
      for (const entry of entries) {
        const { part } = entry;
        if (!part.motion) continue;
        if (!showAll && shownTypes.has(part.motion.type)) continue;
        shownTypes.add(part.motion.type);
        const element = document.createElement("button");
        element.type = "button";
        element.className =
          "absolute top-0 left-0 rounded-lg text-xs font-medium text-slate-900 shadow-md transition-shadow hover:ring-2 hover:ring-orange-500";
        element.title = part.motion.label ?? part.name;
        const line = document.createElement("span");
        line.className =
          "pointer-events-none absolute top-1/2 left-1/2 -z-10 h-px origin-left bg-white/95 shadow-sm after:absolute after:right-0 after:-top-0.5 after:size-1.5 after:rounded-full after:bg-white";
        const caption = document.createElement("span");
        caption.className = "block max-w-36 truncate rounded-lg bg-white/95 px-2.5 py-1";
        caption.textContent = element.title;
        element.append(line, caption);
        element.onclick = () => latestPropsRef.current.onTriggerPartMotion(part.id);
        container.append(element);
        runtime.labels.push({ element, anchor: entry.calloutLocalAnchor, entry });
      }
    }

    const box = new THREE.Box3().setFromObject(root);
    const sphere = new THREE.Sphere();
    box.getBoundingSphere(sphere);
    runtime.assemblyBox = box;
    runtime.assemblyCenter = sphere.center.clone();
    runtime.assemblyRadius = Math.max(sphere.radius, 25);

    const r = runtime.assemblyRadius;
    const trySceneKind = props.tryScene ?? "studio";
    if (trying) addTryScene(root, box, r, trySceneKind);
    if (runtime.gtaoPass) {
      const aoPad = Math.max(24, r * 0.65);
      runtime.gtaoPass.setSceneClipBox(
        new THREE.Box3(
          new THREE.Vector3(box.min.x - aoPad, box.min.y - 4, box.min.z - aoPad),
          new THREE.Vector3(box.max.x + aoPad, box.max.y + aoPad, box.max.z + aoPad),
        ),
      );
      runtime.gtaoPass.updateGtaoMaterial({
        radius: Math.max(8, Math.min(26, r * 0.16)),
      });
    }
    const nextPreset = props.studioPreset ?? "studio";
    if (runtime.envPreset !== nextPreset) {
      const nextEnv = createStudioSoftboxEnv(runtime.renderer, nextPreset);
      runtime.envRenderTarget.dispose();
      runtime.envRenderTarget = nextEnv;
      runtime.envPreset = nextPreset;
      runtime.scene.environment = nextEnv.texture;
    }
    const editorBackdrop = getEditorStudioBackdrop(nextPreset);
    runtime.scene.background = trying
      ? new THREE.Color(
          nextPreset === "editorial"
            ? 0xded5c8
            : nextPreset === "clay"
              ? 0xd6dae0
              : trySceneKind === "workbench"
                ? 0xe4e0d8
                : 0xeae8e3,
        )
      : trays
        ? new THREE.Color(0x11151b)
        : (editorBackdrop ?? new THREE.Color(0x10141b));
    runtime.keyLight.color.setHex(
      nextPreset === "editorial" ? 0xffe8cc : nextPreset === "daylight" ? 0xffffff : 0xfff8ef,
    );
    const light = runtime.keyLight;
    light.target.position.copy(sphere.center);
    runtime.scene.add(light.target);
    light.position.set(trying ? -1.3 * r : 1.5 * r, 2.6 * r, 1.9 * r).add(sphere.center);
    const frustumHalf = 2.2 * r;
    Object.assign(light.shadow.camera, {
      left: -frustumHalf,
      right: frustumHalf,
      top: frustumHalf,
      bottom: -frustumHalf,
      near: 0.1,
      far: 9 * r,
    });
    // Scale normalBias to ~1.7 shadow texels in mm so thin beveled rims never speckle.
    const texelMm = (frustumHalf * 2) / 2048;
    light.shadow.normalBias = Math.max(0.16, texelMm * 1.7);
    light.shadow.bias = -0.00025;
    light.shadow.camera.updateProjectionMatrix();

    runtime.camera.far = Math.max(4000, r * 40);
    runtime.camera.updateProjectionMatrix();
    runtime.controls.maxDistance = Math.max(1600, r * 20);

    const cameraKey = `${props.mode}:${props.spec.title}`;
    if (runtime.cameraInitializedKey !== cameraKey) {
      runtime.cameraInitializedKey = cameraKey;
      if (trying || trays) {
        const direction = trays
          ? new THREE.Vector3(0.08, 1, 0.52)
          : new THREE.Vector3(0.32, 0.34, 1);
        const distance = (r * (trays ? 3.5 : 4.6)) / Math.min(1, runtime.camera.aspect);
        runtime.camera.position
          .copy(sphere.center)
          .addScaledVector(direction.normalize(), distance);
        runtime.controls.target.copy(sphere.center);
        runtime.controls.update();
      } else {
        applyCameraPreset(
          runtime.camera,
          runtime.controls,
          runtime.assemblyCenter,
          runtime.assemblyRadius,
          plate ? "top" : "iso",
        );
      }
    }

    const result = applyEntriesState(runtime, latestPropsRef.current);
    latestPropsRef.current.onStressSummary?.(result.stressSummary);
    latestPropsRef.current.onOverhangSummary?.(result.overhangSummary);
    latestPropsRef.current.onThicknessSummary?.(result.thicknessSummary);
    runtime.requestRender();
  }, [
    props.spec,
    props.compiledMeshes,
    props.mode,
    props.studioPreset,
    props.tryScene,
    props.trayFallback,
    props.showAllCallouts,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- builds optional ghost wireframe diff overlay when comparing revisions
  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!runtime || runtime.disposed) return;
    clearGroup(runtime.compareGroup);
    if (props.compareSpec && props.mode === "editor") {
      const { root } = buildAssemblyScene(props.compareSpec);
      root.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.castShadow = false;
          obj.receiveShadow = false;
          obj.material = new THREE.MeshBasicMaterial({
            color: 0x38bdf8,
            wireframe: true,
            transparent: true,
            opacity: 0.24,
            depthWrite: false,
          });
        } else if (obj instanceof THREE.LineSegments) {
          obj.visible = false;
        }
      });
      runtime.compareGroup.add(root);
    }
    runtime.requestRender();
  }, [props.compareSpec, props.mode]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- updates imperative Three.js transforms, clipping plane, analysis colors, gizmo, and overlays
  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!runtime || runtime.disposed) return;
    runtime.playing = props.playingMotion;
    runtime.hasActiveSpinners = (props.spinningPartIds?.size ?? 0) > 0;
    const result = applyEntriesState(runtime, props);
    props.onStressSummary?.(result.stressSummary);
    props.onOverhangSummary?.(result.overhangSummary);
    props.onThicknessSummary?.(result.thicknessSummary);
    runtime.requestRender();
  }, [props]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lazily builds/disposes progressive GPU PathTracer when Photo Render mode is active
  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!runtime || runtime.disposed) return;
    const wantsPathTrace =
      Boolean(props.pathTrace) && (props.mode === "editor" || props.mode === "try");
    const ptKey = wantsPathTrace
      ? `${props.mode}:${props.spec.title}:${props.spec.parts.length}:${props.compiledMeshes?.size ?? 0}:${props.studioPreset ?? "studio"}:${props.explodeAmount.toFixed(2)}`
      : null;

    if (!wantsPathTrace || !ptKey) {
      if (runtime.pathTracer) {
        runtime.pathTraceGeneration += 1;
        runtime.pathTracer.dispose();
        runtime.pathTracer = null;
        runtime.pathTraceKey = null;
        runtime.lastReportedSamples = -1;
        latestPropsRef.current.onPathTraceSamples?.(0, 96);
        runtime.requestRender();
      }
      return;
    }

    if (runtime.pathTraceKey === ptKey && runtime.pathTracer) {
      runtime.requestRender();
      return;
    }

    runtime.pathTraceGeneration += 1;
    const gen = runtime.pathTraceGeneration;
    runtime.pathTraceKey = ptKey;
    runtime.lastReportedSamples = -1;
    if (runtime.pathTracer) {
      runtime.pathTracer.dispose();
      runtime.pathTracer = null;
    }
    const studioPreset = props.studioPreset ?? "studio";
    const isLightScene = props.mode === "try";
    void createStudioPathTracer({
      renderer: runtime.renderer,
      camera: runtime.camera,
      entries: runtime.entries,
      assemblyBox: runtime.assemblyBox,
      assemblyRadius: runtime.assemblyRadius,
      studioPreset,
      isLightScene,
    })
      .then((handle) => {
        if (runtime.disposed || runtime.pathTraceGeneration !== gen) {
          handle.dispose();
          return;
        }
        runtime.pathTracer = handle;
        runtime.requestRender();
      })
      .catch((error: unknown) => {
        console.warn("[Build3D] GPU PathTracer initialization failed:", error);
        if (runtime.pathTraceGeneration === gen) {
          runtime.pathTraceKey = null;
        }
      });
  }, [
    props.pathTrace,
    props.mode,
    props.spec,
    props.compiledMeshes,
    props.studioPreset,
    props.explodeAmount,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves imperative Three.js camera on preset request
  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!runtime || runtime.disposed || !props.cameraPresetRequest) return;
    applyCameraPreset(
      runtime.camera,
      runtime.controls,
      runtime.assemblyCenter,
      runtime.assemblyRadius,
      props.cameraPresetRequest.preset,
    );
    runtime.pathTracer?.syncCamera();
    runtime.requestRender();
  }, [props.cameraPresetRequest]);

  const handleViewCubePreset = (preset: Build3DCameraPreset) => {
    const runtime = runtimeRef.current;
    if (!runtime || runtime.disposed) return;
    applyCameraPreset(
      runtime.camera,
      runtime.controls,
      runtime.assemblyCenter,
      runtime.assemblyRadius,
      preset,
    );
    runtime.pathTracer?.syncCamera();
    runtime.requestRender();
  };

  return (
    <div
      ref={containerRef}
      className="relative h-full w-full min-h-0 flex-1 overflow-hidden bg-background"
      data-build3d-viewport
    >
      {props.mode === "editor" || props.mode === "try" ? (
        <Build3DViewCube onSelectPreset={handleViewCubePreset} />
      ) : null}
    </div>
  );
}
