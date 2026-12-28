import * as THREE from "three";
import { expect, it, onTestFinished } from "vite-plus/test";
import { requestShaders } from "./build3dShaders";

it("asks for the shaders a scene is then drawn with, cut or whole, and keeps them for the next", () => {
  const renderer = new THREE.WebGLRenderer();
  onTestFinished(() => renderer.dispose());
  renderer.localClippingEnabled = true;
  const cut = new THREE.MeshStandardMaterial({ clippingPlanes: [new THREE.Plane()] });
  const whole = new THREE.MeshStandardMaterial();
  const scene = new THREE.Scene();
  for (const material of [cut, whole]) scene.add(new THREE.Mesh(new THREE.BoxGeometry(), material));
  const camera = new THREE.PerspectiveCamera();
  camera.position.z = 5;
  const shaders = () => renderer.info.programs?.map(({ cacheKey }) => cacheKey);

  requestShaders(renderer, scene, camera, null);
  const requested = shaders();
  expect(requested).toHaveLength(2);
  renderer.render(scene, camera);
  expect(renderer.info.render.calls).toBe(2);
  expect(shaders()).toEqual(requested);

  cut.dispose();
  whole.dispose();
  expect(shaders()).toEqual(requested);
});
