import { useEffect, useLayoutEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { observeResize } from "~/lib/observeResize";
import {
  buildAssemblyScene,
  computePartStressScore,
  stressScoreToColor,
  type BuiltPartEntry,
} from "./build3dGeometry";
import type { Build3DSpec } from "./build3dSchema";

export type Build3DCameraPreset = "iso" | "front" | "side" | "top";

export interface Build3DViewportProps {
  readonly spec: Build3DSpec;
  readonly mode: "editor" | "try";
  readonly selectedPartId: string | null;
  readonly highlightedPartIds: ReadonlySet<string>;
  readonly hiddenPartIds: ReadonlySet<string>;
  readonly wireframe: boolean;
  readonly xray: boolean;
  readonly exploded: boolean;
  readonly stressOverlay: boolean;
  readonly stressLoadNewtons: number;
  readonly motionValues: Readonly<Record<string, number>>;
  readonly playingMotion: boolean;
  readonly cameraPresetRequest: {
    readonly id: number;
    readonly preset: Build3DCameraPreset;
  } | null;
  readonly onSelectPart: (partId: string | null) => void;
  readonly onTriggerPartMotion: (partId: string) => void;
}

interface ThreeRuntime {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  readonly stopObservingResize: () => void;
  assemblyRoot: THREE.Group | null;
  entries: ReadonlyArray<BuiltPartEntry>;
  assemblyCenter: THREE.Vector3;
  assemblyRadius: number;
  spinAngle: number;
  rafId: number | null;
  lastFrameMs: number;
  playing: boolean;
  disposed: boolean;
  requestRender: () => void;
}

function disposeObjectTree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments) {
      obj.geometry.dispose();
      if (Array.isArray(obj.material)) {
        for (const mat of obj.material) mat.dispose();
      } else {
        obj.material.dispose();
      }
    }
  });
}

function applyCameraPreset(
  camera: THREE.PerspectiveCamera,
  controls: OrbitControls,
  center: THREE.Vector3,
  radius: number,
  preset: Build3DCameraPreset,
): void {
  const dist = Math.max(radius * 2.55, 80);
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

function applyEntriesState(
  runtime: ThreeRuntime,
  props: {
    readonly selectedPartId: string | null;
    readonly highlightedPartIds: ReadonlySet<string>;
    readonly hiddenPartIds: ReadonlySet<string>;
    readonly wireframe: boolean;
    readonly xray: boolean;
    readonly exploded: boolean;
    readonly stressOverlay: boolean;
    readonly stressLoadNewtons: number;
    readonly motionValues: Readonly<Record<string, number>>;
  },
): void {
  const center = runtime.assemblyCenter;
  const hasHighlight = props.highlightedPartIds.size > 0;
  const axisVec = new THREE.Vector3();
  const pivotVec = new THREE.Vector3();
  const offsetVec = new THREE.Vector3();
  const quat = new THREE.Quaternion();

  for (const entry of runtime.entries) {
    const { part, group, mesh, edges, baseMaterial, basePosition, baseRotation } = entry;
    const isHidden = props.hiddenPartIds.has(part.id);
    group.visible = !isHidden;
    if (isHidden) continue;

    // Reset transform to base
    group.position.copy(basePosition);
    group.rotation.copy(baseRotation);

    // Exploded view offset radially away from assembly center
    if (props.exploded) {
      offsetVec.subVectors(basePosition, center);
      if (offsetVec.lengthSq() > 0.01) {
        offsetVec.multiplyScalar(0.55);
        group.position.add(offsetVec);
      }
    }

    // Apply Try-it motion
    if (part.motion) {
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

    // Material styling: selection, stress heatmap, x-ray, wireframe
    const isSelected = props.selectedPartId === part.id;
    const isStepHighlighted = props.highlightedPartIds.has(part.id);
    const mat = mesh.material as THREE.MeshStandardMaterial;
    mat.wireframe = props.wireframe;

    if (props.stressOverlay) {
      const score = computePartStressScore(part, props.stressLoadNewtons);
      mat.color.copy(stressScoreToColor(score));
      mat.emissive.setHex(0x000000);
      mat.transparent = false;
      mat.opacity = 1;
    } else {
      mat.color.copy(baseMaterial.color);
      mat.emissive.setHex(isSelected ? 0x3b2416 : isStepHighlighted ? 0x16323b : 0x000000);
      const dimmed = hasHighlight && !isStepHighlighted;
      const baseOpacity =
        part.material === "glass" ? Math.min(part.opacity ?? 0.58, 0.58) : (part.opacity ?? 1);
      const targetOpacity = props.xray
        ? Math.min(baseOpacity, 0.28)
        : dimmed
          ? Math.min(baseOpacity, 0.24)
          : baseOpacity;
      mat.transparent = targetOpacity < 0.99;
      mat.opacity = targetOpacity;
    }

    const edgeMat = edges.material as THREE.LineBasicMaterial;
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
}

export function Build3DViewport(props: Build3DViewportProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const runtimeRef = useRef<ThreeRuntime | null>(null);
  const latestPropsRef = useRef(props);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the latest props to a ref that the Three.js RAF loop and DOM pointer handlers read without tearing down the WebGL context
  useLayoutEffect(() => {
    latestPropsRef.current = props;
  });

  // Initialize Three.js WebGL renderer, lights, grid, and OrbitControls once.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the imperative Three.js WebGLRenderer, OrbitControls, and DOM event lifecycle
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

    // Studio lighting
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

    // Build-plate studio grid
    const grid = new THREE.GridHelper(320, 32, 0x4b5563, 0x1c2026);
    grid.position.y = -0.05;
    scene.add(grid);

    // Subtle orange X/Z origin axes like CAD viewports
    const axisMat = new THREE.LineBasicMaterial({
      color: 0xe26735,
      transparent: true,
      opacity: 0.35,
    });
    const xLine = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-160, 0, 0),
        new THREE.Vector3(160, 0, 0),
      ]),
      axisMat,
    );
    const zLine = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0, 0, -160),
        new THREE.Vector3(0, 0, 160),
      ]),
      axisMat,
    );
    scene.add(xLine, zLine);

    const runtime: ThreeRuntime = {
      renderer,
      scene,
      camera,
      controls,
      stopObservingResize: () => {},
      assemblyRoot: null,
      entries: [],
      assemblyCenter: new THREE.Vector3(0, 40, 0),
      assemblyRadius: 80,
      spinAngle: 0,
      rafId: null,
      lastFrameMs: performance.now(),
      playing: false,
      disposed: false,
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

    // Click picking (distinguish click vs orbit drag)
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downX = 0;
    let downY = 0;

    const handlePointerDown = (event: PointerEvent) => {
      downX = event.clientX;
      downY = event.clientY;
    };

    const handlePointerUp = (event: PointerEvent) => {
      const moved = Math.hypot(event.clientX - downX, event.clientY - downY);
      if (moved > 5 || !runtime.assemblyRoot) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const meshes = runtime.entries
        .filter((entry) => entry.group.visible)
        .map((entry) => entry.mesh);
      const hits = raycaster.intersectObjects(meshes, false);
      const firstHit = hits[0];
      const partId =
        firstHit && typeof firstHit.object.userData?.partId === "string"
          ? (firstHit.object.userData.partId as string)
          : null;
      if (partId && latestPropsRef.current.mode === "try") {
        const hitEntry = runtime.entries.find((e) => e.part.id === partId);
        if (hitEntry?.part.motion) {
          latestPropsRef.current.onTriggerPartMotion(partId);
        }
      }
      latestPropsRef.current.onSelectPart(partId);
    };

    renderer.domElement.addEventListener("pointerdown", handlePointerDown);
    renderer.domElement.addEventListener("pointerup", handlePointerUp);
    runtimeRef.current = runtime;

    return () => {
      runtime.disposed = true;
      if (runtime.rafId !== null) cancelAnimationFrame(runtime.rafId);
      stopResize();
      controls.removeEventListener("change", runtime.requestRender);
      renderer.domElement.removeEventListener("pointerdown", handlePointerDown);
      renderer.domElement.removeEventListener("pointerup", handlePointerUp);
      if (runtime.assemblyRoot) {
        scene.remove(runtime.assemblyRoot);
        disposeObjectTree(runtime.assemblyRoot);
      }
      controls.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      runtimeRef.current = null;
    };
  }, []);

  // Rebuild Three.js geometry when the 3D spec changes.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronizes the Three.js scene graph with the declarative 3D spec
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
    runtime.assemblyCenter = sphere.center.clone();
    runtime.assemblyRadius = Math.max(sphere.radius, 25);

    applyCameraPreset(
      runtime.camera,
      runtime.controls,
      runtime.assemblyCenter,
      runtime.assemblyRadius,
      "iso",
    );
    applyEntriesState(runtime, latestPropsRef.current);
    runtime.requestRender();
  }, [props.spec]);

  // Update visual / motion / stress state without rebuilding geometry.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies transforms and material flags directly to the Three.js scene without rebuilding meshes
  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!runtime || runtime.disposed) return;
    runtime.playing = props.playingMotion;
    applyEntriesState(runtime, {
      selectedPartId: props.selectedPartId,
      highlightedPartIds: props.highlightedPartIds,
      hiddenPartIds: props.hiddenPartIds,
      wireframe: props.wireframe,
      xray: props.xray,
      exploded: props.exploded,
      stressOverlay: props.stressOverlay,
      stressLoadNewtons: props.stressLoadNewtons,
      motionValues: props.motionValues,
    });
    runtime.requestRender();
  }, [
    props.selectedPartId,
    props.highlightedPartIds,
    props.hiddenPartIds,
    props.wireframe,
    props.xray,
    props.exploded,
    props.stressOverlay,
    props.stressLoadNewtons,
    props.motionValues,
    props.playingMotion,
  ]);

  // Apply explicit camera preset requests.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves the imperative Three.js camera and OrbitControls target on preset click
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
