import { AdditiveBlending, BufferGeometry, DoubleSide, LineSegments, ShaderMaterial, Vector3 } from "three";
import fragmentShader from "../shaders/surface.frag.glsl?raw";
import vertexShader from "../shaders/surface.vert.glsl?raw";

const GRID_DEGREES = 20;
const GRID_STEP = 4;

export class SurfaceMaterial extends ShaderMaterial {
  constructor(color: number[], near: number, far: number, gamma = 2.2) {
    super({
      uniforms: {
        uColor: { value: new Vector3(...color.map((channel) => channel / 255)) },
        uNear: { value: near },
        uFar: { value: far },
        uGamma: { value: gamma },
      },
      vertexShader,
      fragmentShader,
      side: DoubleSide,
      blending: AdditiveBlending,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
  }
  setBrightness(near: number, far: number) {
    this.uniforms.uNear.value = near;
    this.uniforms.uFar.value = far;
  }
}
export function createGrid(locate: (lat: number, lon: number) => { x: number; y: number; z: number }, material: SurfaceMaterial) {
  const points: Vector3[] = [];
  const add = (lat: number, lon: number) => {
    const { x, y, z } = locate(lat, lon);
    points.push(new Vector3(x, y, z));
  };
  for (let lon = -180; lon < 180; lon += GRID_DEGREES) {
    for (let lat = -80; lat < 80; lat += GRID_STEP) {
      add(lat, lon);
      add(lat + GRID_STEP, lon);
    }
  }
  for (let lat = -80; lat <= 80; lat += GRID_DEGREES) {
    for (let lon = -180; lon < 180; lon += GRID_STEP) {
      add(lat, lon);
      add(lat, lon + GRID_STEP);
    }
  }
  return new LineSegments(new BufferGeometry().setFromPoints(points), material);
}
