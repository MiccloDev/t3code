import { useEffect, useLayoutEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { observeResize } from "~/lib/observeResize";
import {
  applyVertexStressHeatmap,
  buildAssemblyScene,
  type BuiltPartEntry,
  type PartStressSummary,
  type StressLoadDirection,
} from "./build3dGeometry";
import type { Build3DSpec } from "./build3dSchema";

export type Build3DCameraPreset = "iso" | "front" | "side" | "top";
export type Build3DToolMode = "select" | "measure" | "section" | "change";
export type Build3DSectionAxis = "x" | "y" | "z";

export interface Build3DMeasurement {
  readonly p1: readonly [number, number, number];
  readonly p2: readonly [number, number, number];
  readonly distanceMm: number;
  readonly dx: number;
  readonly dy: number;
  readonly dz: number;
}

export interface Build3DChangePin {
  readonly partId: string;
  readonly partName: string;
  readonly pointMm: readonly [number, number, number];
}

export interface Build3DViewportProps {
  readonly spec: Build3DSpec;
  readonly mode: "editor" | "try" | "plate";
  readonly toolMode: Build3DToolMode;
  readonly selectedPartId: string | null;
  readonly highlightedPartIds: ReadonlySet<string>;
  readonly hiddenPartIds: ReadonlySet<string>;
  readonly wireframe: boolean;
  readonly xray: boolean;
  readonly explodeAmount: number;
  readonly sectionAxis: Build3DSectionAxis;
  readonly sectionPosition: number;
  readonly stressOverlay: boolean;
  readonly stressPartId: string | null;
  readonly stressLoadNewtons: number;
  readonly stressDirection: StressLoadDirection;
  readonly motionValues: Readonly<Record<string, number>>;
  readonly playingMotion: boolean;
  readonly measurement: Build3DMeasurement | null;
  readonly changePin: Build3DChangePin | null;
  readonly buildPlateBedMm?: readonly [number, number, number] | undefined;
  readonly cameraPresetRequest: {
    readonly id: number;
    readonly preset: Build3DCameraPreset;
  } | null;
  readonly onSelectPart: (partId: string | null) => void;
  readonly onSetMotionValue: (partId: string, value: number) => void;
  readonly onTriggerPartMotion: (partId: string) => void;
  readonly onMeasurementChange: (measurement: Build3DMeasurement | null) => void;
  readonly onChangePin: (pin: Build3DChangePin | null) => void;
  readonly onStressSummary?: ((summary: PartStressSummary | null) => void) | undefined;
}

interface ThreeRuntime {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  readonly clippingPlane: THREE.Plane;
  readonly measureGroup: THREE.Group;
  readonly pinGroup: THREE.Group;
  readonly plateGroup: THREE.Group;
  assemblyRoot: THREE.Group | null;
  entries: ReadonlyArray<BuiltPartEntry>;
  assemblyBox: THREE.Box3;
  assemblyCenter: THREE.Vector3;
  assemblyRadius: number;
  spinAngle: number;
  rafId: number | null;
  lastFrameMs: number;
  playing: boolean;
  disposed: boolean;
  measureAnchor: THREE.Vector3 | null;
  requestRender: () => void;
}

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
  const dist = Math.max(radius * 2.55, 85);
  switch (preset) {
    case "front":
      camera.position.set(center.x, center.y, center.z + dist);
      break;
    case "side":
      camera.position.set(center.x + dist, center.y, center.z);
      break;
    case "top":
      camera.position.set(center.x, center.y + dist, center.z + 0.01);
      break;
    case "iso":
    default:
      camera.position.set(center.x + dist * 0.62, center.y + dist * 0.48, center.z + dist * 0.78);
      break;
  }
  controls.target.copy(center);
  controls.update();
}

function rebuildOverlays(runtime: ThreeRuntime, props: Build3DViewportProps): void {
  // Measurement line
  clearGroup(runtime.measureGroup);
  if (props.measurement) {
    const a = new THREE.Vector3(...props.measurement.p1);
    const b = new THREE.Vector3(...props.measurement.p2);
    const lineGeom = new THREE.BufferGeometry().setFromPoints([a, b]);
    const lineMat = new THREE.LineBasicMaterial({ color: 0xf97316, depthTest: false });
    const line = new THREE.Line(lineGeom, lineMat);
    line.renderOrder = 10;
    const dotGeom = new THREE.SphereGeometry(2.2, 14, 12);
    const dotMat = new THREE.MeshBasicMaterial({ color: 0xf97316, depthTest: false });
    const dotA = new THREE.Mesh(dotGeom, dotMat);
    dotA.position.copy(a);
    dotA.renderOrder = 11;
    const dotB = new THREE.Mesh(dotGeom.clone(), dotMat.clone());
    dotB.position.copy(b);
    dotB.renderOrder = 11;
    runtime.measureGroup.add(line, dotA, dotB);
  }

  // Change annotation pin
  clearGroup(runtime.pinGroup);
  if (props.changePin) {
    const p = new THREE.Vector3(...props.changePin.pointMm);
    const pinGeom = new THREE.SphereGeometry(3.2, 16, 14);
    const pinMat = new THREE.MeshBasicMaterial({ color: 0xf97316, depthTest: false });
    const pin = new THREE.Mesh(pinGeom, pinMat);
    pin.position.copy(p);
    pin.renderOrder = 12;
    const ringGeom = new THREE.RingGeometry(4.2, 5.8, 24);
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

  // Build plate outline in plate mode
  clearGroup(runtime.plateGroup);
  if (props.mode === "plate" && props.buildPlateBedMm) {
    const [bx, by] = props.buildPlateBedMm;
    const hw = bx / 2;
    const hd = by / 2;
    const borderGeom = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-hw, 0.2, -hd),
      new THREE.Vector3(hw, 0.2, -hd),
      new THREE.Vector3(hw, 0.2, hd),
      new THREE.Vector3(-hw, 0.2, hd),
      new THREE.Vector3(-hw, 0.2, -hd),
    ]);
    const borderMat = new THREE.LineBasicMaterial({ color: 0x38bdf8 });
    runtime.plateGroup.add(new THREE.Line(borderGeom, borderMat));
  }
}

function applyEntriesState(
  runtime: ThreeRuntime,
  props: Build3DViewportProps,
): PartStressSummary | null {
  const center = runtime.assemblyCenter;
  const hasHighlight = props.highlightedPartIds.size > 0;
  const axisVec = new THREE.Vector3();
  const pivotVec = new THREE.Vector3();
  const offsetVec = new THREE.Vector3();
  const quat = new THREE.Quaternion();

  // Configure cross-section clipping plane
  const sectionActive = props.mode === "editor" && props.toolMode === "section";
  runtime.renderer.localClippingEnabled = sectionActive;
  if (sectionActive) {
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

  for (const entry of runtime.entries) {
    const { part, group, mesh, edges, baseMaterial, basePosition, baseRotation } = entry;
    const isHidden = props.hiddenPartIds.has(part.id);
    group.visible = !isHidden;
    if (isHidden) continue;

    group.position.copy(basePosition);
    group.rotation.copy(baseRotation);

    if (props.explodeAmount > 0.01 && props.mode !== "plate") {
      offsetVec.subVectors(basePosition, center);
      if (offsetVec.lengthSq() > 0.01) {
        offsetVec.multiplyScalar(props.explodeAmount * 0.85);
        group.position.add(offsetVec);
      }
    }

    if (part.motion && props.mode !== "plate") {
      const val = props.motionValues[part.id] ?? 0;
      if (part.motion.type === "slide") {
        axisVec.set(part.motion.axis[0], part.motion.axis[1], part.motion.axis[2]).normalize();
        group.position.addScaledVector(axisVec, val * part.motion.distance);
      } else if (part.motion.type === "hinge") {
        const deg = part.motion.minDeg + val * (part.motion.maxDeg - part.motion.minDeg);
        const rad = (deg * Math.PI) / 180;
        axisVec.set(part.motion.axis[0], part.motion.axis[1], part.motion.axis[2]).normalize();
        pivotVec.set(part.motion.pivot[0], part.motion.pivot[1], part.motion.pivot[2]);
        offsetVec.subVectors(group.position, pivotVec);
        quat.setFromAxisAngle(axisVec, rad);
        offsetVec.applyQuaternion(quat);
        group.position.copy(pivotVec).add(offsetVec);
        group.quaternion.premultiply(quat);
      } else if (part.motion.type === "spin") {
        const rpm = part.motion.rpm ?? 30;
        const angle = (runtime.playing ? runtime.spinAngle * (rpm / 30) : 0) + val * Math.PI * 2;
        axisVec.set(part.motion.axis[0], part.motion.axis[1], part.motion.axis[2]).normalize();
        quat.setFromAxisAngle(axisVec, angle);
        group.quaternion.premultiply(quat);
      }
    }

    const isSelected = props.selectedPartId === part.id;
    const isStepHighlighted = props.highlightedPartIds.has(part.id);
    const mat = mesh.material as THREE.MeshStandardMaterial;
    mat.wireframe = props.wireframe;
    mat.clippingPlanes = sectionActive ? [runtime.clippingPlane] : [];
    mat.side = sectionActive ? THREE.DoubleSide : THREE.FrontSide;

    const isStressTarget =
      props.stressOverlay && (props.stressPartId === null || props.stressPartId === part.id);
    if (isStressTarget) {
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
      mat.needsUpdate = true;
    } else {
      if (mat.vertexColors) {
        mat.vertexColors = false;
        mat.needsUpdate = true;
      }
      mat.color.copy(baseMaterial.color);
      mat.emissive.setHex(isSelected ? 0x3b2416 : isStepHighlighted ? 0x16323b : 0x000000);
      const dimmed =
        (hasHighlight && !isStepHighlighted) ||
        (props.stressOverlay && props.stressPartId !== null);
      const baseOpacity =
        part.material === "glass" ? Math.min(part.opacity ?? 0.58, 0.58) : (part.opacity ?? 1);
      const targetOpacity = props.xray
        ? Math.min(baseOpacity, 0.26)
        : dimmed
          ? Math.min(baseOpacity, 0.18)
          : baseOpacity;
      mat.transparent = targetOpacity < 0.99;
      mat.opacity = targetOpacity;
    }

    const edgeMat = edges.material as THREE.LineBasicMaterial;
    edgeMat.clippingPlanes = sectionActive ? [runtime.clippingPlane] : [];
    if (isSelected) {
      edgeMat.color.setHex(0xf97316);
      edgeMat.opacity = 0.95;
    } else if (isStepHighlighted) {
      edgeMat.color.setHex(0x38bdf8);
      edgeMat.opacity = 0.9;
    } else {
      edgeMat.color.setHex(0x111316);
      edgeMat.opacity = props.wireframe ? 0.15 : 0.42;
    }
  }

  rebuildOverlays(runtime, props);
  return latestStressSummary;
}

export function Build3DViewport(props: Build3DViewportProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const runtimeRef = useRef<ThreeRuntime | null>(null);
  const latestPropsRef = useRef(props);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes latest props to a ref read by Three.js RAF and DOM pointer handlers
  useLayoutEffect(() => {
    latestPropsRef.current = props;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the imperative Three.js WebGLRenderer, OrbitControls, and pointer interaction lifecycle
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b0c0e);

    const camera = new THREE.PerspectiveCamera(38, width / height, 0.5, 4000);
    camera.position.set(160, 125, 195);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.maxDistance = 1600;
    controls.minDistance = 20;

    const hemi = new THREE.HemisphereLight(0xf8fafc, 0x1e242b, 0.85);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff7ed, 1.35);
    keyLight.position.set(140, 220, 160);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.width = 1024;
    keyLight.shadow.mapSize.height = 1024;
    keyLight.shadow.camera.near = 10;
    keyLight.shadow.camera.far = 700;
    keyLight.shadow.camera.left = -200;
    keyLight.shadow.camera.right = 200;
    keyLight.shadow.camera.top = 200;
    keyLight.shadow.camera.bottom = -200;
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xbae6fd, 0.45);
    fillLight.position.set(-160, 90, -120);
    scene.add(fillLight);

    const grid = new THREE.GridHelper(360, 36, 0x4b5563, 0x1c2026);
    grid.position.y = -0.05;
    scene.add(grid);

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
    scene.add(xLine, zLine);

    const measureGroup = new THREE.Group();
    const pinGroup = new THREE.Group();
    const plateGroup = new THREE.Group();
    scene.add(measureGroup, pinGroup, plateGroup);

    const runtime: ThreeRuntime = {
      renderer,
      scene,
      camera,
      controls,
      clippingPlane: new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0),
      measureGroup,
      pinGroup,
      plateGroup,
      assemblyRoot: null,
      entries: [],
      assemblyBox: new THREE.Box3(),
      assemblyCenter: new THREE.Vector3(0, 40, 0),
      assemblyRadius: 80,
      spinAngle: 0,
      rafId: null,
      lastFrameMs: performance.now(),
      playing: false,
      disposed: false,
      measureAnchor: null,
      requestRender: () => {
        if (runtime.disposed || runtime.rafId !== null) return;
        runtime.lastFrameMs = performance.now();
        const tick = (now: number) => {
          runtime.rafId = null;
          if (runtime.disposed) return;
          const dt = Math.min(0.1, (now - runtime.lastFrameMs) / 1000);
          runtime.lastFrameMs = now;
          const needsDamp = controls.update();
          if (runtime.playing) {
            runtime.spinAngle += dt * Math.PI;
            applyEntriesState(runtime, latestPropsRef.current);
          }
          renderer.render(scene, camera);
          if (runtime.playing || needsDamp) {
            runtime.rafId = requestAnimationFrame(tick);
          }
        };
        runtime.rafId = requestAnimationFrame(tick);
      },
    };

    const stopResize = observeResize(container, () => {
      if (runtime.disposed) return;
      const w = Math.max(container.clientWidth, 1);
      const h = Math.max(container.clientHeight, 1);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      runtime.requestRender();
    });
    controls.addEventListener("change", runtime.requestRender);

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downX = 0;
    let downY = 0;
    let draggingMotionPartId: string | null = null;
    let draggingMotionType: "slide" | "hinge" | "spin" | null = null;
    let draggingMotionStartVal = 0;

    const raycastHit = (event: PointerEvent): THREE.Intersection | null => {
      if (!runtime.assemblyRoot) return null;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const meshes = runtime.entries
        .filter((entry) => entry.group.visible)
        .map((entry) => entry.mesh);
      return raycaster.intersectObjects(meshes, false)[0] ?? null;
    };

    const handlePointerDown = (event: PointerEvent) => {
      downX = event.clientX;
      downY = event.clientY;
      const currentProps = latestPropsRef.current;
      if (currentProps.mode === "try" && event.button === 0) {
        const hit = raycastHit(event);
        const partId =
          hit && typeof hit.object.userData?.partId === "string"
            ? (hit.object.userData.partId as string)
            : null;
        const entry = partId ? runtime.entries.find((item) => item.part.id === partId) : null;
        if (entry?.part.motion) {
          draggingMotionPartId = entry.part.id;
          draggingMotionType = entry.part.motion.type;
          draggingMotionStartVal = currentProps.motionValues[entry.part.id] ?? 0;
          controls.enabled = false;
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
      if (draggingMotionType === "hinge") {
        const delta = (dy - dx * 0.4) / 140;
        const nextVal = Math.min(1, Math.max(0, draggingMotionStartVal + delta));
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
      const currentProps = latestPropsRef.current;
      if (draggingMotionPartId) {
        const entry = runtime.entries.find((item) => item.part.id === draggingMotionPartId);
        if (entry?.part.motion?.type === "slide" && entry.part.motion.springBack !== false) {
          currentProps.onSetMotionValue(draggingMotionPartId, 0);
        }
        draggingMotionPartId = null;
        draggingMotionType = null;
        controls.enabled = true;
        return;
      }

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
        if (!runtime.measureAnchor) {
          runtime.measureAnchor = hit.point.clone();
          const pt: readonly [number, number, number] = [hit.point.x, hit.point.y, hit.point.z];
          currentProps.onMeasurementChange({
            p1: pt,
            p2: pt,
            distanceMm: 0,
            dx: 0,
            dy: 0,
            dz: 0,
          });
        } else {
          const a = runtime.measureAnchor;
          const b = hit.point;
          currentProps.onMeasurementChange({
            p1: [a.x, a.y, a.z],
            p2: [b.x, b.y, b.z],
            distanceMm: a.distanceTo(b),
            dx: Math.abs(b.x - a.x),
            dy: Math.abs(b.y - a.y),
            dz: Math.abs(b.z - a.z),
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
        const hitEntry = runtime.entries.find((e) => e.part.id === partId);
        if (hitEntry?.part.motion) {
          currentProps.onTriggerPartMotion(partId);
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
      if (runtime.rafId !== null) cancelAnimationFrame(runtime.rafId);
      stopResize();
      controls.removeEventListener("change", runtime.requestRender);
      renderer.domElement.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      if (runtime.assemblyRoot) {
        scene.remove(runtime.assemblyRoot);
        disposeObjectTree(runtime.assemblyRoot);
      }
      clearGroup(measureGroup);
      clearGroup(pinGroup);
      clearGroup(plateGroup);
      controls.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      runtimeRef.current = null;
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- rebuilds imperative Three.js meshes when declarative spec changes
  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!runtime || runtime.disposed) return;

    if (runtime.assemblyRoot) {
      runtime.scene.remove(runtime.assemblyRoot);
      disposeObjectTree(runtime.assemblyRoot);
    }

    const { root, entries } = buildAssemblyScene(props.spec);
    runtime.assemblyRoot = root;
    runtime.entries = entries;
    runtime.scene.add(root);

    const box = new THREE.Box3().setFromObject(root);
    const sphere = new THREE.Sphere();
    box.getBoundingSphere(sphere);
    runtime.assemblyBox = box;
    runtime.assemblyCenter = sphere.center.clone();
    runtime.assemblyRadius = Math.max(sphere.radius, 25);

    applyCameraPreset(
      runtime.camera,
      runtime.controls,
      runtime.assemblyCenter,
      runtime.assemblyRadius,
      props.mode === "plate" ? "top" : "iso",
    );
    const summary = applyEntriesState(runtime, latestPropsRef.current);
    latestPropsRef.current.onStressSummary?.(summary);
    runtime.requestRender();
  }, [props.spec, props.mode]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- updates imperative Three.js transforms, clipping plane, stress colors, and overlays
  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!runtime || runtime.disposed) return;
    runtime.playing = props.playingMotion;
    const summary = applyEntriesState(runtime, props);
    props.onStressSummary?.(summary);
    runtime.requestRender();
  }, [props]);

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
    runtime.requestRender();
  }, [props.cameraPresetRequest]);

  return (
    <div
      ref={containerRef}
      className="relative h-full w-full min-h-0 flex-1 overflow-hidden bg-background"
      data-build3d-viewport
    />
  );
}
