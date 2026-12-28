import { parseBuild3DSpec } from "@t3tools/shared/build3d";
import * as THREE from "three";
import { describe, expect, it } from "vite-plus/test";
import { grabPart } from "./build3dDrag";

const VIEW = { width: 1200, height: 800 };

/** A part with this motion at `basePosition`, carried by something turned about Y. */
function carried(motion: object, basePosition = new THREE.Vector3(), turnedDeg = 0) {
  const parts = [{ id: "part", shape: "box", size: [1, 1, 1], motion }];
  const [part] = parseBuild3DSpec(JSON.stringify({ title: "Model", parts }))!.parts;
  const carrier = new THREE.Group();
  carrier.rotation.y = THREE.MathUtils.degToRad(turnedDeg);
  const group = new THREE.Group();
  carrier.add(group);
  carrier.updateMatrixWorld(true);
  return { part: part!, group, basePosition, parentId: "carrier" };
}

function cameraAt(...position: [number, number, number]) {
  const camera = new THREE.PerspectiveCamera(36, VIEW.width / VIEW.height, 1, 5000);
  camera.position.set(...position);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return camera;
}

/** How far a pointer travels to go from one point of the model to another. */
function travel(camera: THREE.Camera, from: THREE.Vector3, to: THREE.Vector3): [number, number] {
  const [a, b] = [from.clone().project(camera), to.clone().project(camera)];
  return [((b.x - a.x) * VIEW.width) / 2, ((a.y - b.y) * VIEW.height) / 2];
}

describe("dragging a part of a model", () => {
  it("keeps a drawer under the pointer, whichever way its cabinet is turned", () => {
    const camera = cameraAt(300, 200, 400);
    const point = new THREE.Vector3(10, 0, 20);
    for (const [turnedDeg, x, z] of [
      [0, 0, 1],
      [90, 1, 0],
    ] as const) {
      const entry = carried({ type: "slide", axis: "z", distance: 40 }, undefined, turnedDeg);
      const drag = grabPart({ entry, point, value: 0.25, camera, view: VIEW });
      const pulled = point.clone().add(new THREE.Vector3(x * 20, 0, z * 20));
      expect(drag(...travel(camera, point, pulled))).toBeCloseTo(0.75, 1);
      expect(drag(...travel(camera, point, pulled.addScaledVector(pulled, 9)))).toBe(1);
    }
  });

  it("turns an arm that a turned stand carries as far as the pointer goes round", () => {
    const camera = cameraAt(400, 60, 0);
    const pivot = new THREE.Vector3(0, 40, 0);
    const entry = carried(
      { type: "hinge", axis: "z", pivot: [0, 40, 0], minDeg: -60, maxDeg: 60 },
      undefined,
      90,
    );
    const point = new THREE.Vector3(0, 100, 0);
    const drag = grabPart({ entry, point, value: 0.5, camera, view: VIEW });
    const turnedTo = (degrees: number) =>
      point
        .clone()
        .sub(pivot)
        .applyAxisAngle(new THREE.Vector3(1, 0, 0), THREE.MathUtils.degToRad(degrees))
        .add(pivot);
    expect(drag(...travel(camera, point, turnedTo(30)))).toBeCloseTo(0.75, 1);
    expect(drag(...travel(camera, point, turnedTo(-30)))).toBeCloseTo(0.25, 1);
  });

  it("opens a lid by its front edge, and counts the turns of a wheel", () => {
    const camera = cameraAt(0, 150, 400);
    const lid = carried({ type: "hinge", axis: "x", pivot: [0, 0, -30], minDeg: -90, maxDeg: 0 });
    const edge = new THREE.Vector3(0, 0, 30);
    const open = grabPart({ entry: lid, point: edge, value: 1, camera, view: VIEW });
    expect(open(0, -1000)).toBe(0);
    expect(open(0, -20)).toBeLessThan(1);
    expect(open(0, 20)).toBe(1);

    const wheel = carried({ type: "spin", axis: "z" });
    const rim = new THREE.Vector3(20, 0, 0);
    const front = cameraAt(0, 0, 400);
    const turn = grabPart({ entry: wheel, point: rim, value: 0, camera: front, view: VIEW });
    let turns = 0;
    for (let degrees = 0; degrees <= 720; degrees += 30) {
      const at = rim.clone().applyAxisAngle(new THREE.Vector3(0, 0, 1), (degrees * Math.PI) / 180);
      turns = turn(...travel(front, rim, at));
    }
    expect(turns).toBeCloseTo(2, 5);
  });

  it("stays calm where a part is grabbed on its axis, or moves straight at the eye", () => {
    const camera = cameraAt(0, 0, 400);
    const knob = carried({ type: "dial", axis: "y" });
    const drawer = carried({ type: "slide", axis: "z", distance: 60 });
    for (const [entry, nearer] of [
      [knob, null],
      [drawer, 30],
    ] as const) {
      const point = new THREE.Vector3(0, 0, 0.01);
      const drag = grabPart({ entry, point, value: 0.5, camera, view: VIEW });
      expect(Math.abs(drag(1, 1) - 0.5)).toBeLessThan(0.05);
      if (nearer !== null) expect(drag(0, nearer)).toBeGreaterThan(0.5);
    }
  });
});
