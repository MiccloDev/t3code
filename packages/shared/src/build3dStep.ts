import { resolveSpecWorldTransforms, type Build3DSpec } from "./build3d.ts";
import type { Build3DSource } from "./build3dAssembly.ts";
import { meshToBrep, offSurface, sideways, type Brep, type BrepCurve } from "./build3dBrep.ts";
import { compileExactParts } from "./build3dExact.ts";
import { zUp, type Point3 } from "./build3dMesh.ts";
import { writeBrepSolidAsStep, type Build3DEngineFiles } from "./build3dOcct.ts";
import { fullColor } from "./build3dPrint.ts";

/** A part of an assembly, in millimeters. */
interface StepPart {
  readonly name: string;
  /** Red, green and blue from 0 to 1, the way screens and web colors count them. */
  readonly color: Point3;
  /** From 0 for clear to 1 for solid. */
  readonly opacity: number;
  /** Where the part's own origin goes, and which way its x and z axes point there. */
  readonly placement: { readonly origin: Point3; readonly x: Point3; readonly z: Point3 };
  /** The part's solids, or a STEP file to take them from as they are. */
  readonly shape: Brep | string;
}

/** The mesh a shape was rebuilt from is no more exact than this. */
const UNCERTAINTY_MM = 1e-5;

const decimals = (value: number, digits: number) => {
  const text = value.toFixed(digits).replace(/0+$/, "");
  return text === "-0." ? "0." : text;
};
const length = (value: number) => decimals(value, 6);
const refs = (ids: ReadonlyArray<string>) => `(${ids.join(",")})`;

/** Quotes text for STEP, which spells letters beyond plain English as hexadecimal numbers. */
function quote(value: string): string {
  const plain = value.replaceAll("\\", "\\\\").replaceAll("'", "''");
  const spelled = plain.replace(/[^\x20-\x7e]+/g, (letters) => {
    const codes = Array.from({ length: letters.length }, (_, at) =>
      letters.charCodeAt(at).toString(16).toUpperCase().padStart(4, "0"),
    );
    return `\\X2\\${codes.join("")}\\X0\\`;
  });
  return `'${spelled}'`;
}

function createEntities() {
  const lines: string[] = [];
  const shared = new Map<string, string>();
  const add = (text: string) => `#${lines.push(`#${lines.length + 1}=${text};`)}`;
  /** Points, directions and surfaces mean the same wherever they are used, so one copy will do. */
  const share = (text: string) => {
    const known = shared.get(text) ?? add(text);
    shared.set(text, known);
    return known;
  };
  const point = (at: Point3) => share(`CARTESIAN_POINT('',(${at.map(length).join(",")}))`);
  const direction = (along: Point3) =>
    share(`DIRECTION('',(${along.map((value) => decimals(value, 10)).join(",")}))`);
  const axes = (origin: Point3, z: Point3, x: Point3) =>
    `AXIS2_PLACEMENT_3D('',${point(origin)},${direction(z)},${direction(x)})`;
  return { lines, add, share, point, direction, axes };
}
type Entities = ReturnType<typeof createEntities>;

const minus = (a: Point3, b: Point3): Point3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const times = (a: Point3, by: number): Point3 => [a[0] * by, a[1] * by, a[2] * by];
const dot = (a: Point3, b: Point3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function writeSurface(
  { share, axes }: Entities,
  { surface, middle }: Brep["faces"][number],
): string {
  // Surfaces that close on themselves start opposite the face, so that no face runs over the start.
  if (surface.kind === "sphere") {
    const away = times(offSurface(surface, middle).normal, -1);
    const placement = share(axes(surface.origin, sideways(away)[0], away));
    return share(`SPHERICAL_SURFACE('',${placement},${length(surface.radius)})`);
  }
  if (surface.kind === "plane") {
    const placement = share(axes(surface.origin, surface.axis, sideways(surface.axis)[0]));
    return share(`PLANE('',${placement})`);
  }
  const from = minus(middle, surface.origin);
  const outwards = minus(from, times(surface.axis, dot(from, surface.axis)));
  const reach = Math.hypot(...outwards);
  const away = reach > 1e-6 ? times(outwards, -1 / reach) : sideways(surface.axis)[0];
  if (surface.kind === "cone") {
    const widening = times(surface.axis, Math.sign(surface.growth) || 1);
    const placement = share(axes(surface.origin, widening, away));
    const slope = Math.atan(Math.abs(surface.growth));
    return share(
      `CONICAL_SURFACE('',${placement},${length(surface.radius)},${decimals(slope, 10)})`,
    );
  }
  const placement = share(axes(surface.origin, surface.axis, away));
  if (surface.kind === "cylinder") {
    return share(`CYLINDRICAL_SURFACE('',${placement},${length(surface.radius)})`);
  }
  const radii = `${length(surface.radius)},${length(surface.tube)}`;
  return share(
    surface.radius > surface.tube
      ? `TOROIDAL_SURFACE('',${placement},${radii})`
      : `DEGENERATE_TOROIDAL_SURFACE('',${placement},${radii},.T.)`,
  );
}

function writeCurve(
  { share, point, direction, axes }: Entities,
  curve: BrepCurve,
  start: Point3,
  end: Point3,
): string {
  if (curve.kind === "line") {
    const along = minus(end, start);
    const heading = direction(times(along, 1 / (Math.hypot(...along) || 1)));
    return share(`LINE('',${point(start)},${share(`VECTOR('',${heading},1.)`)})`);
  }
  if (curve.kind === "circle") {
    const outwards = minus(start, curve.center);
    const square = minus(outwards, times(curve.axis, dot(outwards, curve.axis)));
    const heading = times(square, 1 / Math.hypot(...square));
    const placement = share(axes(curve.center, curve.axis, heading));
    return share(`CIRCLE('',${placement},${length(curve.radius)})`);
  }
  if (curve.kind === "ellipse") {
    const placement = share(axes(curve.center, curve.axis, curve.along));
    return share(`ELLIPSE('',${placement},${curve.radii.map(length).join(",")})`);
  }
  // Each stretch is a cubic that leaves one point and reaches the next in the given directions.
  const { points, directions, lengths } = curve;
  const steer = (at: number, by: number) =>
    point(minus(points[at]!, times(directions[at]!, -by / 3)));
  const controls = lengths.flatMap((stretch, at) => [steer(at, stretch), steer(at + 1, -stretch)]);
  const knots = [0];
  for (const stretch of lengths) knots.push(knots.at(-1)! + stretch);
  const repeats = knots.map((_, at) => (at === 0 || at === lengths.length ? 4 : 2));
  return share(
    `B_SPLINE_CURVE_WITH_KNOTS('',3,${refs([
      point(points[0]!),
      ...controls,
      point(points.at(-1)!),
    ])},.UNSPECIFIED.,.F.,.F.,(${repeats.join(",")}),(${knots
      .map((knot) => decimals(knot, 8))
      .join(",")}),.UNSPECIFIED.)`,
  );
}

function writeSolids(entities: Entities, brep: Brep, name: string): string[] {
  const { add, point } = entities;
  const vertices = brep.points.map((at) => add(`VERTEX_POINT('',${point(at)})`));
  const edges = brep.edges.map(({ start, end, curve }) => {
    const path = writeCurve(entities, curve, brep.points[start]!, brep.points[end]!);
    return add(`EDGE_CURVE('',${vertices[start]!},${vertices[end]!},${path},.T.)`);
  });
  const faces = brep.faces.map((face) => {
    const bounds = face.loops.map((loop, at) => {
      const steps = loop.map(({ edge, forward }) =>
        add(`ORIENTED_EDGE('',*,*,${edges[edge]!},${forward ? ".T." : ".F."})`),
      );
      const outline = add(`EDGE_LOOP('',${refs(steps)})`);
      return add(`${at === 0 ? "FACE_OUTER_BOUND" : "FACE_BOUND"}('',${outline},.T.)`);
    });
    const surface = writeSurface(entities, face);
    return add(`ADVANCED_FACE('',${refs(bounds)},${surface},${face.outward ? ".T." : ".F."})`);
  });
  const shell = (own: ReadonlyArray<number>) =>
    add(`CLOSED_SHELL('',${refs(own.map((face) => faces[face]!))})`);
  return brep.solids.map((solid) => {
    const outside = shell(solid.faces);
    if (solid.voids.length === 0) {
      return add(`MANIFOLD_SOLID_BREP(${quote(name)},${outside})`);
    }
    const hollows = solid.voids.map((hollow) =>
      add(`ORIENTED_CLOSED_SHELL('',*,${shell(hollow)},.T.)`),
    );
    return add(`BREP_WITH_VOIDS(${quote(name)},${outside},${refs(hollows)})`);
  });
}

/** Copies the solids of another STEP file, with everything they are made of. */
function takeSolids({ add }: Entities, step: string): string[] {
  const source = new Map<string, string>();
  for (const [, id, text] of step.matchAll(/(#\d+)\s*=\s*((?:'[^']*'|[^';])*);/g)) {
    source.set(id!, text!.replace(/\s*\n\s*/g, ""));
  }
  const taken = new Map<string, string>();
  const take = (id: string): string => {
    const known = taken.get(id);
    if (known) return known;
    const text = source.get(id) ?? "";
    // The curve in space comes first. Its copies on both surfaces follow from it.
    const curve = /^(?:SURFACE|SEAM)_CURVE\('[^']*',(#\d+)/.exec(text)?.[1];
    const own = curve
      ? take(curve)
      : add(text.replace(/'[^']*'|#\d+/g, (word) => (word.startsWith("#") ? take(word) : word)));
    taken.set(id, own);
    return own;
  };
  return Array.from(source)
    .filter(([, text]) => /^(?:MANIFOLD_SOLID_BREP|BREP_WITH_VOIDS)\(/.test(text))
    .map(([id]) => take(id));
}

/** Writes named, colored parts as an AP214 STEP file, the kind that every CAD program opens. */
function writeStep(title: string, parts: ReadonlyArray<StepPart>, savedAt: string): string {
  const entities = createEntities();
  const { lines, add, share, axes } = entities;

  const application = add(
    "APPLICATION_CONTEXT('core data for automotive mechanical design processes')",
  );
  add(
    `APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,${application})`,
  );
  const productContext = add(`PRODUCT_CONTEXT('',${application},'mechanical')`);
  const designContext = add(
    `PRODUCT_DEFINITION_CONTEXT('part definition',${application},'design')`,
  );
  const millimeter = add("(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))");
  const radian = add("(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))");
  const steradian = add("(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())");
  const uncertainty = add(
    `UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(${UNCERTAINTY_MM.toExponential().replace("e", ".E")}),${millimeter},'distance_accuracy_value','confusion accuracy')`,
  );
  const space = add(
    `(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${uncertainty}))GLOBAL_UNIT_ASSIGNED_CONTEXT((${millimeter},${radian},${steradian}))REPRESENTATION_CONTEXT('Context #1','3D Context with UNIT and UNCERTAINTY'))`,
  );
  const home = add(axes([0, 0, 0], [0, 0, 1], [1, 0, 0]));

  const addProduct = (name: string, shape: string) => {
    const product = add(`PRODUCT(${quote(name)},${quote(name)},'',(${productContext}))`);
    add(`PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,(${product}))`);
    const version = add(`PRODUCT_DEFINITION_FORMATION('','',${product})`);
    const definition = add(`PRODUCT_DEFINITION('design','',${version},${designContext})`);
    const form = add(`PRODUCT_DEFINITION_SHAPE('','',${definition})`);
    add(`SHAPE_DEFINITION_REPRESENTATION(${form},${shape})`);
    return definition;
  };

  const usedNames = new Set([title]);
  // Some programs take parts with the same name for the same part.
  const nameOnce = (name: string) => {
    let unique = name;
    for (let copy = 2; usedNames.has(unique); copy += 1) unique = `${name} (${copy})`;
    usedNames.add(unique);
    return unique;
  };
  const styled: string[] = [];
  const written = parts.map(({ name, color, opacity, placement, shape }) => {
    const solids =
      typeof shape === "string" ? takeSolids(entities, shape) : writeSolids(entities, shape, name);
    const rgb = share(`COLOUR_RGB('',${color.map((value) => decimals(value, 6)).join(",")})`);
    const fill = share(`FILL_AREA_STYLE('',(${share(`FILL_AREA_STYLE_COLOUR('',${rgb})`)}))`);
    const sides = [share(`SURFACE_STYLE_FILL_AREA(${fill})`)];
    if (opacity < 1) {
      const clear = share(`SURFACE_STYLE_TRANSPARENT(${decimals(1 - opacity, 6)})`);
      sides.push(
        share(`SURFACE_STYLE_RENDERING_WITH_PROPERTIES(.NORMAL_SHADING.,${rgb},(${clear}))`),
      );
    }
    const usage = share(
      `SURFACE_STYLE_USAGE(.BOTH.,${share(`SURFACE_SIDE_STYLE('',${refs(sides)})`)})`,
    );
    const style = share(`PRESENTATION_STYLE_ASSIGNMENT((${usage}))`);
    for (const solid of solids) styled.push(add(`STYLED_ITEM('color',(${style}),${solid})`));
    const representation = add(
      `ADVANCED_BREP_SHAPE_REPRESENTATION('',${refs([home, ...solids])},${space})`,
    );
    return {
      name: nameOnce(name),
      representation,
      place: add(axes(placement.origin, placement.z, placement.x)),
    };
  });

  const assembly = add(
    `SHAPE_REPRESENTATION('',${refs([home, ...written.map(({ place }) => place)])},${space})`,
  );
  const whole = addProduct(title, assembly);
  for (const [at, { name, representation, place }] of written.entries()) {
    const definition = addProduct(name, representation);
    const use = add(
      `NEXT_ASSEMBLY_USAGE_OCCURRENCE('${at + 1}',${quote(name)},'',${whole},${definition},$)`,
    );
    const placed = add(`PRODUCT_DEFINITION_SHAPE('Placement','Placement of an item',${use})`);
    const move = add(`ITEM_DEFINED_TRANSFORMATION('','',${home},${place})`);
    const link = add(
      `(REPRESENTATION_RELATIONSHIP('','',${representation},${assembly})REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(${move})SHAPE_REPRESENTATION_RELATIONSHIP())`,
    );
    add(`CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(${link},${placed})`);
  }
  add(`MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',${refs(styled)},${space})`);

  return [
    "ISO-10303-21;",
    "HEADER;",
    "FILE_DESCRIPTION((''),'2;1');",
    `FILE_NAME(${quote(title)},'${savedAt.slice(0, 19)}',(''),(''),'T3 Code','T3 Code','');`,
    "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));",
    "ENDSEC;",
    "DATA;",
    ...lines,
    "ENDSEC;",
    "END-ISO-10303-21;",
    "",
  ].join("\n");
}

function readColor(color: string): Point3 {
  const value = Number.parseInt(fullColor(color).slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255].map(
    (part) => part / 255,
  ) as unknown as Point3;
}

/**
 * Exports a build as a STEP assembly with a named, colored component for every part, laid out as
 * in `spec`.
 */
export async function exportBuild3DToStep(
  input: {
    readonly source: Build3DSource;
    readonly spec: Build3DSpec;
    /** The time to note in the file, in ISO 8601. */
    readonly savedAt: string;
  },
  engines?: Build3DEngineFiles,
): Promise<{
  readonly text: string;
  /** Names of parts that are not solid. */
  readonly leftOut: ReadonlyArray<string>;
}> {
  const { spec } = input;
  const exactParts = await compileExactParts(input.source, spec, engines);
  const world = resolveSpecWorldTransforms(spec);
  const parts: StepPart[] = [];
  const leftOut: string[] = [];
  for (const part of spec.parts) {
    const exact = exactParts.get(part.id);
    const matrix = world.get(part.id)?.matrix;
    const shape = exact?.brep
      ? await writeBrepSolidAsStep(exact.brep.solid, exact.brep.origin, engines)
      : exact && meshToBrep(exact.points, exact.indices);
    if (!shape || !matrix) {
      leftOut.push(part.name);
      continue;
    }
    const column = (at: number) => zUp([matrix[at]!, matrix[at + 1]!, matrix[at + 2]!]);
    const opacity = part.opacity ?? 1;
    parts.push({
      name: part.name,
      color: readColor(part.color),
      opacity: part.material === "glass" ? Math.min(opacity, 0.3) : opacity,
      placement: { origin: column(12), x: column(0), z: column(4) },
      shape,
    });
  }
  return { text: writeStep(spec.title, parts, input.savedAt), leftOut };
}
