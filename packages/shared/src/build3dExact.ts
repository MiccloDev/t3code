import type { Build3DSpec } from "./build3d.ts";
import type { Build3DSource } from "./build3dAssembly.ts";
import { compileDeclarativeSpecWithManifold, type ExactSolid } from "./build3dManifold.ts";
import { zUp, type Point3 } from "./build3dMesh.ts";
import { executeCadScriptWithBrepSupport, type Build3DEngineFiles } from "./build3dOcct.ts";

/** A part's surface as its engine knows it, in millimeters around the part's origin with Z up. */
export interface ExactPart {
  readonly points: ReadonlyArray<Point3>;
  readonly indices: ArrayLike<number>;
  /** What `cad.brep` made it from, unless the part was resized since. */
  readonly brep: { readonly solid: unknown; readonly origin: Point3 } | null;
}

/**
 * Runs a build again for its solids, which are more exact than the meshes on screen. Parts take the
 * size they have in `spec`, which may have been edited since.
 */
export async function compileExactParts(
  source: Build3DSource,
  spec: Build3DSpec,
  engines?: Build3DEngineFiles,
): Promise<ReadonlyMap<string, ExactPart>> {
  const solids = new Map<string, { readonly solid: ExactSolid; readonly origin: Point3 }>();
  const onPart = (partId: string, solid: ExactSolid, origin: Point3) => {
    solids.set(partId, { solid, origin });
  };
  const compiled =
    source.kind === "cad"
      ? await executeCadScriptWithBrepSupport(source.cadScript, {
          engines,
          paramOverrides: source.paramOverrides,
          onPart,
        })
      : await compileDeclarativeSpecWithManifold(spec, { wasmUrl: engines?.manifold, onPart });
  if (!compiled.ok) throw new Error(compiled.error ?? "The build could not be compiled.");

  const sizes = new Map(spec.parts.map((part) => [part.id, part.size]));
  const parts = new Map<string, ExactPart>();
  for (const { part, mesh } of compiled.parts) {
    const exact = solids.get(part.id);
    const size = sizes.get(part.id);
    if (!exact || !size) continue;
    const { solid, origin } = exact;
    const stretch = size.map((length, axis) => length / part.size[axis]!);
    const { positions, indices } = solid.kind === "mesh" ? solid : mesh;
    const from = solid.kind === "mesh" ? origin : [0, 0, 0];
    parts.set(part.id, {
      points: Array.from({ length: positions.length / 3 }, (_, vertex) =>
        zUp(
          [0, 1, 2].map(
            (axis) => (positions[vertex * 3 + axis]! - from[axis]!) * stretch[axis]!,
          ) as unknown as Point3,
        ),
      ),
      indices,
      brep:
        solid.kind === "brep" && stretch.every((factor) => Math.abs(factor - 1) < 1e-6)
          ? { solid: solid.solid, origin }
          : null,
    });
  }
  return parts;
}
