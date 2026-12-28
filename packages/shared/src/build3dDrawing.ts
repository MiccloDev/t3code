import {
  inferPartFabrication,
  resolveSpecWorldTransforms,
  type Build3DPart,
  type Build3DSpec,
} from "./build3d.ts";
import { computeAssemblyMassProperties, type AssemblyMassProperties } from "./build3dAnalysis.ts";
import {
  drawSolids,
  PATH_STEPS_PER_UNIT,
  prepareSolid,
  type LineArtSolid,
  type LineArtView,
  type Vec3,
} from "./build3dLineArt.ts";
import type { CompiledManifoldMesh } from "./build3dManifold.ts";

/** With more parts, the hidden lines cover up the drawing they should explain. */
const HIDDEN_LINES_MAX_PARTS = 8;
/** The parts list has room for this many, so later parts get no number in the drawing either. */
const LISTED_PARTS = 19;
const CALLOUT_GAP = 22;

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

interface SheetView extends Omit<LineArtView, "center" | "unitsPerMm"> {
  readonly title: string;
  readonly subtitle: string;
  readonly box: readonly [number, number, number, number];
  readonly zoom?: number;
  /** The size of the model across and down the view; without one the view gets no dimensions. */
  readonly spanMm?: readonly [number, number];
  readonly sectionMark?: boolean;
  /** Finds a part that is round in this view, by its size across and down. */
  readonly roundPart?: (size: Vec3) => readonly [number, number];
}

const turn = (degrees: number) =>
  [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)] as const;

/** Moves callouts apart, top to bottom, so that they stay between `top` and `bottom`. */
function spreadCallouts(
  wanted: ReadonlyArray<number>,
  top: number,
  bottom: number,
): ReadonlyArray<number> {
  const placed: number[] = [];
  for (const y of wanted)
    placed.push(Math.max(y, (placed.at(-1) ?? top - CALLOUT_GAP) + CALLOUT_GAP));
  for (let at = placed.length - 1, limit = bottom; at >= 0; at -= 1, limit -= CALLOUT_GAP) {
    placed[at] = Math.min(placed[at]!, limit);
  }
  return placed;
}

/** Draws a model as an A3 sheet: four views, overall sizes, numbered parts, a parts list and a title block. */
export function generateBuild3DBlueprintSvg(
  spec: Build3DSpec,
  meshesByPartId: ReadonlyMap<string, CompiledManifoldMesh>,
  massProps?: AssemblyMassProperties | null,
): string {
  const mass = massProps ?? computeAssemblyMassProperties(spec, meshesByPartId);
  const massById = new Map(mass.parts.map((p) => [p.partId, p]));
  const worldMap = resolveSpecWorldTransforms(
    spec,
    new Map(Array.from(meshesByPartId, ([id, mesh]) => [id, mesh.localBounds])),
  );

  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const parts: Build3DPart[] = [];
  const solids: LineArtSolid[] = [];
  for (const part of spec.parts) {
    const mesh = meshesByPartId.get(part.id);
    const matrix = worldMap.get(part.id)?.matrix;
    if (!mesh || !matrix) continue;
    const local = mesh.positions;
    const world = new Float64Array(local.length);
    for (let at = 0; at < local.length; at += 3) {
      for (let axis = 0; axis < 3; axis += 1) {
        const value =
          matrix[axis]! * local[at]! +
          matrix[axis + 4]! * local[at + 1]! +
          matrix[axis + 8]! * local[at + 2]! +
          matrix[axis + 12]!;
        world[at + axis] = value;
        if (value < min[axis]!) min[axis] = value;
        if (value > max[axis]!) max[axis] = value;
      }
    }
    parts.push(part);
    solids.push(prepareSolid(world, mesh.indices, part.material === "glass"));
  }
  if (solids.length === 0) {
    min.splice(0, 3, -20, 0, -20);
    max.splice(0, 3, 20, 40, 20);
  }

  const dimW = Math.max(1, max[0]! - min[0]!);
  const dimH = Math.max(1, max[1]! - min[1]!);
  const dimD = Math.max(1, max[2]! - min[2]!);
  const center: Vec3 = [(min[0]! + max[0]!) / 2, (min[1]! + max[1]!) / 2, (min[2]! + max[2]!) / 2];

  // ISO A3 landscape canvas: 1180 x 820 px
  const W = 1180;
  const H = 820;
  const unitsPerMm = Math.min(220 / Math.max(dimW, dimH, dimD, 25), 3.2);
  const [cosYaw, sinYaw] = turn(34);
  const [cosPitch, sinPitch] = turn(24);
  const showHidden = solids.length <= HIDDEN_LINES_MAX_PARTS;

  const views: ReadonlyArray<SheetView> = [
    {
      title: "TOP VIEW (+Y)",
      subtitle: "X-Z PLAN",
      box: [26, 26, 400, 340],
      right: [1, 0, 0],
      up: [0, 0, -1],
      toward: [0, 1, 0],
      spanMm: [dimW, dimD],
      showHidden,
      roundPart: ([x, , z]) => [x, z],
    },
    {
      title: "ISOMETRIC VIEW (3/4)",
      subtitle: "ASSEMBLY CALLOUTS",
      box: [438, 26, 412, 340],
      right: [cosYaw, 0, -sinYaw],
      up: [-sinYaw * sinPitch, cosPitch, -cosYaw * sinPitch],
      toward: [sinYaw * cosPitch, sinPitch, cosYaw * cosPitch],
      zoom: 0.92,
      findSpots: true,
    },
    {
      title: "FRONT VIEW (+Z)",
      subtitle: "X-Y ELEVATION",
      box: [26, 378, 400, 352],
      right: [1, 0, 0],
      up: [0, 1, 0],
      toward: [0, 0, 1],
      spanMm: [dimW, dimH],
      showHidden,
      sectionMark: true,
      roundPart: ([x, y]) => [x, y],
    },
    {
      title: "SECTION A-A CUTAWAY",
      subtitle: `MID-PLANE (X ≤ ${center[0].toFixed(1)})`,
      box: [438, 378, 412, 352],
      right: [0, 0, -1],
      up: [0, 1, 0],
      toward: [1, 0, 0],
      spanMm: [dimD, dimH],
      cutAway: true,
    },
  ];

  const svgParts: string[] = [];
  svgParts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" style="background:#f8fafc;font-family:Inter,ui-sans-serif,system-ui,sans-serif">`,
    `<defs>`,
    `<marker id="arr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#0f4c81"/></marker>`,
    `</defs>`,
    // Outer ISO drawing border & subtle engineering grid
    `<rect x="12" y="12" width="${W - 24}" height="${H - 24}" fill="#ffffff" stroke="#1e293b" stroke-width="2"/>`,
    `<rect x="18" y="18" width="${W - 36}" height="${H - 36}" fill="none" stroke="#94a3b8" stroke-width="0.7"/>`,
  );

  for (const view of views) {
    const [bx, by, bw, bh] = view.box;
    const ox = bx + bw / 2;
    const oy = by + bh / 2 + 6;
    const viewUnitsPerMm = unitsPerMm * (view.zoom ?? 1);
    const art = drawSolids(solids, { ...view, center, unitsPerMm: viewUnitsPerMm });
    const line = (path: string, color: string, width: number, more = "") =>
      path &&
      `<path d="${path}" stroke="${color}" stroke-width="${width * PATH_STEPS_PER_UNIT}"${more}/>`;
    svgParts.push(
      `<g>`,
      `<rect x="${bx}" y="${by}" width="${bw}" height="${bh}" fill="#fcfdff" stroke="#cbd5e1" stroke-width="1"/>`,
      `<text x="${bx + 10}" y="${by + 18}" font-size="11" font-weight="700" fill="#0f172a" letter-spacing="0.06em">${escapeXml(view.title)}</text>`,
      `<text x="${bx + bw - 10}" y="${by + 18}" text-anchor="end" font-size="9" fill="#64748b">${escapeXml(view.subtitle)}</text>`,
      // Centerline crosshairs
      `<line x1="${ox - bw * 0.42}" y1="${oy}" x2="${ox + bw * 0.42}" y2="${oy}" stroke="#e2e8f0" stroke-width="0.7" stroke-dasharray="6 4"/>`,
      `<line x1="${ox}" y1="${by + 28}" x2="${ox}" y2="${by + bh - 16}" stroke="#e2e8f0" stroke-width="0.7" stroke-dasharray="6 4"/>`,
      `<g transform="translate(${ox} ${oy}) scale(${1 / PATH_STEPS_PER_UNIT})" fill="none" stroke-linecap="round" stroke-linejoin="round">`,
      line(art.hidden, "#94a3b8", 0.5, ` stroke-dasharray="30 25"`),
      line(art.hatching, "#ea580c", 0.4),
      line(art.details, "#0f172a", 0.7),
      line(art.outlines, "#0f172a", 1.4),
      line(art.cuts, "#ea580c", 1.2),
      `</g>`,
    );

    const { roundPart } = view;
    const round = roundPart
      ? parts.find((part) => {
          const [across, down] = roundPart(part.size);
          return (
            part.material !== "glass" &&
            Math.abs(across - down) < 1.2 &&
            across >= 10 &&
            across <= 36
          );
        })
      : undefined;
    const roundCenter = round && worldMap.get(round.id)?.worldCenter;
    if (round && roundCenter && view.spanMm) {
      const offset = roundCenter.map((value, axis) => value - center[axis]!);
      const alongAxis = (axis: Vec3) =>
        (axis[0] * offset[0]! + axis[1] * offset[1]! + axis[2] * offset[2]!) * viewUnitsPerMm;
      const rx = ox + alongAxis(view.right);
      const ry = oy - alongAxis(view.up);
      const lx = Math.max(bx + 34, ox - (view.spanMm[0] * viewUnitsPerMm) / 2 - 40);
      const ly = Math.max(by + 42, ry - 30);
      svgParts.push(
        `<line x1="${rx.toFixed(1)}" y1="${ry.toFixed(1)}" x2="${lx.toFixed(1)}" y2="${ly.toFixed(1)}" stroke="#0f4c81" stroke-width="0.85"/>`,
        `<circle cx="${rx.toFixed(1)}" cy="${ry.toFixed(1)}" r="1.8" fill="#0f4c81"/>`,
        `<rect x="${(lx - 26).toFixed(1)}" y="${(ly - 12).toFixed(1)}" width="52" height="14" rx="2" fill="#ffffff" stroke="#0f4c81" stroke-width="0.6"/>`,
        `<text x="${lx.toFixed(1)}" y="${(ly - 2).toFixed(1)}" text-anchor="middle" font-size="8.5" font-weight="700" fill="#0f4c81">Ø${roundPart!(round.size)[0].toFixed(1)}</text>`,
      );
    }
    if (view.sectionMark) {
      svgParts.push(
        `<line x1="${ox.toFixed(1)}" y1="${(by + 30).toFixed(1)}" x2="${ox.toFixed(1)}" y2="${(by + bh - 26).toFixed(1)}" stroke="#ea580c" stroke-width="1.1" stroke-dasharray="9 3 2 3"/>`,
        `<text x="${(ox + 5).toFixed(1)}" y="${(by + 38).toFixed(1)}" font-size="9.5" font-weight="700" fill="#ea580c">A</text>`,
        `<text x="${(ox + 5).toFixed(1)}" y="${(by + bh - 28).toFixed(1)}" font-size="9.5" font-weight="700" fill="#ea580c">A</text>`,
      );
    }

    // Automatic millimeter outer dimension lines
    if (view.spanMm) {
      const [acrossMm, downMm] = view.spanMm;
      const xL = ox - (acrossMm * viewUnitsPerMm) / 2;
      const xR = ox + (acrossMm * viewUnitsPerMm) / 2;
      const yB = oy + (downMm * viewUnitsPerMm) / 2;
      const yT = oy - (downMm * viewUnitsPerMm) / 2;
      const dimY = Math.min(by + bh - 18, yB + 22);
      svgParts.push(
        `<line x1="${xL.toFixed(1)}" y1="${(yB + 4).toFixed(1)}" x2="${xL.toFixed(1)}" y2="${(dimY + 5).toFixed(1)}" stroke="#0f4c81" stroke-width="0.7"/>`,
        `<line x1="${xR.toFixed(1)}" y1="${(yB + 4).toFixed(1)}" x2="${xR.toFixed(1)}" y2="${(dimY + 5).toFixed(1)}" stroke="#0f4c81" stroke-width="0.7"/>`,
        `<line x1="${xL.toFixed(1)}" y1="${dimY.toFixed(1)}" x2="${xR.toFixed(1)}" y2="${dimY.toFixed(1)}" stroke="#0f4c81" stroke-width="0.9" marker-start="url(#arr)" marker-end="url(#arr)"/>`,
        `<rect x="${(ox - 28).toFixed(1)}" y="${(dimY - 8).toFixed(1)}" width="56" height="14" fill="#fcfdff"/>`,
        `<text x="${ox.toFixed(1)}" y="${(dimY + 3).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="600" fill="#0f4c81">${acrossMm.toFixed(1)} mm</text>`,
      );
      const dimX = Math.min(bx + bw - 28, xR + 24);
      svgParts.push(
        `<line x1="${(xR + 4).toFixed(1)}" y1="${yT.toFixed(1)}" x2="${(dimX + 5).toFixed(1)}" y2="${yT.toFixed(1)}" stroke="#0f4c81" stroke-width="0.7"/>`,
        `<line x1="${(xR + 4).toFixed(1)}" y1="${yB.toFixed(1)}" x2="${(dimX + 5).toFixed(1)}" y2="${yB.toFixed(1)}" stroke="#0f4c81" stroke-width="0.7"/>`,
        `<line x1="${dimX.toFixed(1)}" y1="${yT.toFixed(1)}" x2="${dimX.toFixed(1)}" y2="${yB.toFixed(1)}" stroke="#0f4c81" stroke-width="0.9" marker-start="url(#arr)" marker-end="url(#arr)"/>`,
        `<text x="${(dimX + 4).toFixed(1)}" y="${(oy + 3).toFixed(1)}" font-size="10" font-weight="600" fill="#0f4c81" transform="rotate(-90 ${(dimX + 12).toFixed(1)} ${oy.toFixed(1)})" text-anchor="middle">${downMm.toFixed(1)} mm</text>`,
      );
    }

    if (view.findSpots) {
      const shown = parts.flatMap((part, at) => {
        const spot = art.spots[at];
        const number = spec.parts.indexOf(part) + 1;
        return spot && number <= LISTED_PARTS ? [{ number, x: ox + spot[0], y: oy + spot[1] }] : [];
      });
      const perSide = Math.floor((bh - 56) / CALLOUT_GAP) + 1;
      shown.sort((a, b) => a.x - b.x);
      const half = Math.min(perSide, Math.ceil(shown.length / 2));
      const sides = [
        { x: bx + 20, callouts: shown.slice(0, half) },
        { x: bx + bw - 20, callouts: shown.slice(half).slice(-perSide) },
      ];
      for (const side of sides) {
        side.callouts.sort((a, b) => a.y - b.y);
        const spread = spreadCallouts(
          side.callouts.map((callout) => callout.y),
          by + 36,
          by + bh - 20,
        );
        side.callouts.forEach(({ number, x, y }, at) => {
          const labelY = spread[at]!;
          svgParts.push(
            `<line x1="${x.toFixed(1)}" y1="${y.toFixed(1)}" x2="${side.x}" y2="${labelY.toFixed(1)}" stroke="#ea580c" stroke-width="0.8"/>`,
            `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2" fill="#ea580c"/>`,
            `<circle cx="${side.x}" cy="${labelY.toFixed(1)}" r="8.5" fill="#ffffff" stroke="#ea580c" stroke-width="1.2"/>`,
            `<text x="${side.x}" y="${(labelY + 3.5).toFixed(1)}" text-anchor="middle" font-size="9" font-weight="700" fill="#0f172a">${number}</text>`,
          );
        });
      }
    }

    svgParts.push(`</g>`);
  }

  // Right-column Engineering Bill of Materials (BOM) Table
  const bomX = 862;
  const bomY = 26;
  const bomW = 292;
  const bomH = 524;
  svgParts.push(
    `<rect x="${bomX}" y="${bomY}" width="${bomW}" height="${bomH}" fill="#ffffff" stroke="#1e293b" stroke-width="1.2"/>`,
    `<rect x="${bomX}" y="${bomY}" width="${bomW}" height="24" fill="#0f172a"/>`,
    `<text x="${bomX + 10}" y="${bomY + 16}" font-size="10.5" font-weight="700" fill="#ffffff" letter-spacing="0.06em">BILL OF MATERIALS (${spec.parts.length} PARTS)</text>`,
    `<text x="${bomX + 8}" y="${bomY + 40}" font-size="8.5" font-weight="700" fill="#475569">#</text>`,
    `<text x="${bomX + 26}" y="${bomY + 40}" font-size="8.5" font-weight="700" fill="#475569">PART NAME</text>`,
    `<text x="${bomX + 178}" y="${bomY + 40}" font-size="8.5" font-weight="700" fill="#475569">PROCESS</text>`,
    `<text x="${bomX + 284}" y="${bomY + 40}" text-anchor="end" font-size="8.5" font-weight="700" fill="#475569">MASS</text>`,
    `<line x1="${bomX}" y1="${bomY + 46}" x2="${bomX + bomW}" y2="${bomY + 46}" stroke="#cbd5e1" stroke-width="1"/>`,
  );

  const visibleBom = spec.parts.slice(0, LISTED_PARTS);
  for (let i = 0; i < visibleBom.length; i += 1) {
    const part = visibleBom[i]!;
    const pm = massById.get(part.id);
    const ry = bomY + 62 + i * 24;
    if (i % 2 === 1) {
      svgParts.push(
        `<rect x="${bomX + 1}" y="${ry - 14}" width="${bomW - 2}" height="23" fill="#f8fafc"/>`,
      );
    }
    const fab = inferPartFabrication(part, spec.fabrication);
    const shortName = part.name.length > 22 ? `${part.name.slice(0, 21)}…` : part.name;
    svgParts.push(
      `<text x="${bomX + 8}" y="${ry}" font-size="9" font-weight="700" fill="#ea580c">${i + 1}</text>`,
      `<text x="${bomX + 26}" y="${ry}" font-size="9" fill="#0f172a">${escapeXml(shortName)}</text>`,
      `<text x="${bomX + 178}" y="${ry}" font-size="8.5" fill="#475569">${escapeXml(fab)}</text>`,
      `<text x="${bomX + 284}" y="${ry}" text-anchor="end" font-size="9" font-family="ui-monospace,monospace" fill="#0f172a">${pm ? `${pm.massGrams.toFixed(1)}g` : "-"}</text>`,
      `<line x1="${bomX}" y1="${ry + 8}" x2="${bomX + bomW}" y2="${ry + 8}" stroke="#e2e8f0" stroke-width="0.6"/>`,
    );
  }

  if (spec.parts.length > LISTED_PARTS) {
    svgParts.push(
      `<text x="${bomX + 26}" y="${bomY + 62 + LISTED_PARTS * 24}" font-size="9" fill="#475569">+ ${spec.parts.length - LISTED_PARTS} more</text>`,
    );
  }

  // ISO Engineering Title Block (bottom-right)
  const tbX = 862;
  const tbY = 562;
  const tbW = 292;
  const tbH = 168;
  svgParts.push(
    `<rect x="${tbX}" y="${tbY}" width="${tbW}" height="${tbH}" fill="#ffffff" stroke="#0f172a" stroke-width="1.5"/>`,
    `<line x1="${tbX}" y1="${tbY + 46}" x2="${tbX + tbW}" y2="${tbY + 46}" stroke="#0f172a" stroke-width="1"/>`,
    `<line x1="${tbX}" y1="${tbY + 92}" x2="${tbX + tbW}" y2="${tbY + 92}" stroke="#0f172a" stroke-width="1"/>`,
    `<line x1="${tbX}" y1="${tbY + 132}" x2="${tbX + tbW}" y2="${tbY + 132}" stroke="#0f172a" stroke-width="1"/>`,
    `<line x1="${tbX + 146}" y1="${tbY + 46}" x2="${tbX + 146}" y2="${tbY + tbH}" stroke="#0f172a" stroke-width="1"/>`,
    `<text x="${tbX + 10}" y="${tbY + 15}" font-size="8" font-weight="700" fill="#64748b" letter-spacing="0.08em">TITLE / ASSEMBLY</text>`,
    `<text x="${tbX + 10}" y="${tbY + 35}" font-size="14" font-weight="700" fill="#0f172a">${escapeXml(spec.title.slice(0, 32))}</text>`,
    `<text x="${tbX + 10}" y="${tbY + 62}" font-size="8" font-weight="700" fill="#64748b">OVERALL ENVELOPE</text>`,
    `<text x="${tbX + 10}" y="${tbY + 80}" font-size="11" font-family="ui-monospace,monospace" font-weight="700" fill="#0f172a">${dimW.toFixed(1)}×${dimD.toFixed(1)}×${dimH.toFixed(1)} mm</text>`,
    `<text x="${tbX + 156}" y="${tbY + 62}" font-size="8" font-weight="700" fill="#64748b">EST. TOTAL MASS</text>`,
    `<text x="${tbX + 156}" y="${tbY + 80}" font-size="11" font-family="ui-monospace,monospace" font-weight="700" fill="#0f172a">${mass.totalMassGrams.toFixed(1)} g</text>`,
    `<text x="${tbX + 10}" y="${tbY + 108}" font-size="8" font-weight="700" fill="#64748b">CENTER OF MASS</text>`,
    `<text x="${tbX + 10}" y="${tbY + 123}" font-size="9.5" font-family="ui-monospace,monospace" fill="#0f172a">(${mass.centerOfMass.join(", ")})</text>`,
    `<text x="${tbX + 156}" y="${tbY + 108}" font-size="8" font-weight="700" fill="#64748b">STABILITY</text>`,
    `<text x="${tbX + 156}" y="${tbY + 123}" font-size="10" font-weight="700" fill="${mass.stable ? "#16a34a" : "#dc2626"}">${mass.stable ? `STABLE (+${mass.stabilityMarginMm}mm)` : `TIP RISK (${mass.stabilityMarginMm}mm)`}</text>`,
    `<text x="${tbX + 10}" y="${tbY + 148}" font-size="8" font-weight="700" fill="#64748b">UNITS / PROJECTION</text>`,
    `<text x="${tbX + 10}" y="${tbY + 162}" font-size="9.5" fill="#0f172a">MILLIMETERS · THIRD ANGLE</text>`,
    `<text x="${tbX + 156}" y="${tbY + 148}" font-size="8" font-weight="700" fill="#64748b">GENERATED BY</text>`,
    `<text x="${tbX + 156}" y="${tbY + 162}" font-size="9.5" font-weight="700" fill="#0f4c81">T3 CODE 3D CAD</text>`,
  );

  // Bottom engineering notes bar
  svgParts.push(
    `<rect x="26" y="742" width="1128" height="48" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1"/>`,
    `<text x="38" y="760" font-size="9" font-weight="700" fill="#0f172a">ENGINEERING NOTES &amp; TOLERANCES:</text>`,
    `<text x="38" y="777" font-size="9" fill="#475569">${escapeXml((spec.build?.notes ?? "General FDM tolerance ±0.25 mm; check running-fit clearances before production.").slice(0, 165))}</text>`,
    `</svg>`,
  );

  return svgParts.join("\n");
}
