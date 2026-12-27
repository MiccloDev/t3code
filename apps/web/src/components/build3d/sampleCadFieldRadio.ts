export const SAMPLE_CAD_FIELD_RADIO_SCRIPT = `
// Field-01 Parametric Pocket Radio (Manifold-3D t3-cad + cad.sketch + cad.lib + Coupled Kinematics)
const W = cad.param("width", 112, { min: 96, max: 148, step: 2, label: "Chassis Width", unit: "mm" });
const H = cad.param("height", 74, { min: 64, max: 96, step: 2, label: "Chassis Height", unit: "mm" });
const wall = cad.param("wall", 2.8, { min: 1.8, max: 4.6, step: 0.2, label: "Wall Thickness", unit: "mm" });
const gearTeeth = Math.round(cad.param("teeth", 18, { min: 12, max: 26, step: 1, label: "Gear Teeth" }));
const useHexGrille = cad.param("hexGrille", 1, { min: 0, max: 1, step: 1, label: "Speaker Grille (0=Slots, 1=Hex)" });
const D = 28;

const leftX = -Math.round(W * 0.215);
const rightX = Math.round(W * 0.235);
const topY = Math.round(H * 0.2);
const botY = -Math.round(H * 0.2);

// 1. Sculpted beveled chassis with chamfered pockets, cad.lib USB-C & 3.5mm jack ports, and acoustic grille
const outerBody = cad.roundedBox([W, H, D], 5.5);
const innerCavity = cad.roundedBox([W - wall * 2, H - wall * 2, D - wall], 3.2).move(0, 0, -2.5);
const screenPocket = cad.beveledPocket(44, 24, 6, 3.5, 1.1).move(leftX, topY, D / 2 - 2.4);
const grilleCutter = useHexGrille >= 0.5
  ? cad.hexGrille(34, 25, 6, 2.2, 1.1).move(rightX, Math.round(H * 0.08), D / 2 - 1.2)
  : cad.linearArray(cad.slot(30, 2.2, 6), 6, [0, 4.6, 0], true).move(rightX, Math.round(H * 0.08), D / 2 - 1.2);
const gearWindow = cad.chamferedHole(12.4, 8, 1.0, 48).rotate(90, 0, 0).move(leftX, botY, D / 2 - 2.2);
const ledRecess = cad.chamferedHole(1.6, 4, 0.4, 24).rotate(90, 0, 0).move(leftX + 27, topY + 9, D / 2 - 0.8);
const badgePocket = cad.roundedPlate([34, 6.2, 1.0], 1.6, 0).move(rightX, topY + 12, D / 2 - 0.2);
const buttonTrough = cad.roundedBox([42, 8, 12], 1.5).move(-16, H / 2 - 1, 0);
const dialRecess = cad.cylinder(11.5, 8, { segments: 48 }).rotate(0, 0, 90).move(W / 2 - 1, 8, 0);
const volShaftHole = cad.chamferedHole(3.4, 8, 0.7, 32).rotate(90, 0, 0).move(rightX, botY, D / 2 - 2.0);
const antennaHole = cad.chamferedHole(3.2, 10, 0.6, 32).move(W / 2 - 14, H / 2 - 2, -4);
const usbcSideCut = cad.lib.usbcCutout(10).rotate(0, -90, 0).move(-W / 2 + 1, -8, 0);
const audioTopCut = cad.lib.audioJack35Cutout(10).rotate(-90, 0, 0).move(18, H / 2 - 1, 0);

const chassis = outerBody
  .cut(
    innerCavity,
    screenPocket,
    grilleCutter,
    gearWindow,
    ledRecess,
    badgePocket,
    buttonTrough,
    dialRecess,
    volShaftHole,
    antennaHole,
    usbcSideCut,
    audioTopCut,
  )
  .alignBottom(0);

// 2. Crisp dark-slate 3D inlaid "FIELD-01" badge seated cleanly inside the front recess
const titleEmblem = cad.text3d("FIELD-01", { heightMm: 4.3, depthMm: 0.7, strokeMm: 0.85 })
  .move(rightX, H / 2 + topY + 12, D / 2 - 0.15);

// 3. Ergonomic cad.sketch rear access cover with 4 counterbored M3 bolt pockets
const bx = Math.round(W / 2 - 11);
const by = Math.round(H / 2 - 10);
const boltPocket = cad.cylinder(2.9, 6, { segments: 28 }).rotate(90, 0, 0);
const backPlate = cad.sketch(-(W - 5) / 2, -(H - 5) / 2)
  .lineTo((W - 5) / 2, -(H - 5) / 2)
  .lineTo((W - 5) / 2, (H - 5) / 2)
  .lineTo(-(W - 5) / 2, (H - 5) / 2)
  .filletCorners(4.5)
  .close()
  .extrude(3.2, { bevel: 0.7 })
  .cut(
    boltPocket.move(-bx, by, 0),
    boltPocket.move(bx, by, 0),
    boltPocket.move(-bx, -by, 0),
    boltPocket.move(bx, -by, 0),
  )
  .move(0, H / 2, -D / 2 + 1.8);

// 4. Four real helical M3 Allen socket cap screws seated cleanly in the rear pockets
const singleBolt = cad.bolt({ radius: 1.4, length: 2.8, headRadius: 2.55, headHeight: 1.6 }).rotate(-90, 0, 0);
const rearBolts = cad.union(
  singleBolt.move(-bx, H / 2 + by, -D / 2 + 1.4),
  singleBolt.move(bx, H / 2 + by, -D / 2 + 1.4),
  singleBolt.move(-bx, H / 2 - by, -D / 2 + 1.4),
  singleBolt.move(bx, H / 2 - by, -D / 2 + 1.4),
);

// 5. Internal acoustic speaker & DSP core + standard cad.lib USB-C & 3.5mm audio jack
const core = cad.roundedBox([W - 26, H - 28, 12], 2).move(0, H / 2 - 3.5, -1);
const usbcPort = cad.lib.usbcPort().rotate(0, -90, 0).move(-W / 2 + 4.8, H / 2 - 8, 0);
const audioJack = cad.lib.audioJack35().rotate(-90, 0, 0).move(18, H - 7.5, 0);

// 6. High-contrast graphic OLED display + optical acrylic cover + glowing emerald status LED
const screenFrame = cad.roundedPlate([43, 23, 2.2], 3, 0.4).move(leftX, H / 2 + topY, D / 2 - 2.6);
const screenGlass = cad.roundedPlate([41.4, 21.4, 1.1], 2.5, 0).move(leftX, H / 2 + topY, D / 2 - 0.6);
const powerLed = cad.sphere(1.45, 20).move(leftX + 27, H / 2 + topY + 9, D / 2 - 0.5);

// 7. Visible machined brass tuning spur gear + crystal-clear inspection lens
const gearMod = Math.min(1.3, 20.5 / gearTeeth);
const tuningGear = cad.gear({ teeth: gearTeeth, module: gearMod, thickness: 4.5, boreRadius: 2.8 });
const gearDome = cad.cylinder(12.2, 1.4, { bevel: 0.25, segments: 48 }).rotate(90, 0, 0).move(leftX, H / 2 + botY, D / 2 - 0.4);

// 8. Knurled anodized orange side tuning wheel (kinematically coupled to gear + OLED frequency!)
const tuningWheel = cad.knurledCylinder(10.5, 7, 18, 0.85);

// 9. Revolved solid brass front volume knob with stepped shaft
const volKnob = cad.revolve([
  [2.9, -4.5],
  [2.9, -1.6],
  [7.4, -1.6],
  [7.4, 3.4],
  [6.5, 4.6],
  [5.8, 4.6],
  [5.8, 3.9],
  [0, 3.9],
], { segments: 48 }).rotate(90, 0, 0);

// 10. Smooth spline-swept brushed-aluminum external folding carry bail
const bailX = W / 2 + 3.4;
const carryHandle = cad.splineSweep([
  [-bailX + 2.8, 0, 0],
  [-bailX, 0, 0],
  [-bailX, 32, 0],
  [bailX, 32, 0],
  [bailX, 0, 0],
  [bailX - 2.8, 0, 0],
], 2.3, { mode: "fillet", cornerRadius: 9, stepsPerSpan: 7, segments: 20 });

// 11. Telescopic stainless antenna mast
const antenna = cad.cylinder(2.4, 48, { rTop: 1.5, bevel: 0.3, segments: 32 })
  .add(cad.sphere(3.1, 28).move(0, 24, 0))
  .move(W / 2 - 14, H + 21, -4);

// 12. Top tactile transport buttons (Power key toggles OLED + LED power!)
const btnPower = cad.roundedBox([11, 7, 9], 1.4);
const btnBand = cad.roundedBox([11, 7, 9], 1.4);
const btnPreset = cad.roundedBox([11, 7, 9], 1.4);

// 13. Four rubber grip feet resting flush at y = 0
const footX = Math.round(W * 0.34);
const foot = cad.cylinder(5.5, 2.2, { bevel: 0.5, segments: 32 });
const feet = cad.union(
  foot.move(-footX, 1.1, -8),
  foot.move(footX, 1.1, -8),
  foot.move(-footX, 1.1, 8),
  foot.move(footX, 1.1, 8),
);

return {
  title: "Field-01 Pocket Radio",
  summary: "Parametric Manifold-3D pocket field radio with live customizer sliders, graphic OLED display, coupled tuning gear kinematics, cad.lib USB-C & 3.5mm jack, spline-swept aluminum bail, and inlaid 3D typography.",
  fabrication: "assembly",
  parts: [
    { id: "chassis", name: "Main Chassis", group: "3D Print", fabrication: "3d-print", solid: chassis.move(0, 2, 0), color: "#ebe3d2", material: "pla" },
    { id: "title-emblem", name: "FIELD-01 Inlaid Emblem", group: "Decals", fabrication: "decal", solid: titleEmblem.move(0, 2, 0), color: "#1d2a30", material: "matte" },
    { id: "back-plate", name: "Rear Access Cover", group: "3D Print", fabrication: "3d-print", solid: backPlate.move(0, 2, 0), color: "#232a30", material: "matte" },
    { id: "rear-bolts", name: "M3 Socket Head Bolts", group: "Buy / Hardware", fabrication: "hardware", solid: rearBolts.move(0, 2, 0), color: "#c8cfd6", material: "metal" },
    { id: "core", name: "DSP & Speaker Core", group: "Buy / Hardware", fabrication: "hardware", solid: core.move(0, 2, 0), color: "#1d282c", material: "matte" },
    { id: "usbc-port", name: "USB-C Charge Port", group: "Buy / Hardware", fabrication: "hardware", solid: usbcPort.move(0, 2, 0), color: "#c4ccd4", material: "metal" },
    { id: "audio-jack", name: "3.5mm Headphone Jack", group: "Buy / Hardware", fabrication: "hardware", solid: audioJack.move(0, 2, 0), color: "#cca052", material: "brass" },
    { id: "screen-frame", name: "OLED Display Panel", group: "Buy / Hardware", fabrication: "hardware", solid: screenFrame.move(0, 2, 0), color: "#0b0f14", material: "glossy", display: { kind: "oled", title: "FIELD-01 · FM", value: "98.5", subtitle: "MHz", accentColor: "#38f5b8", bars: [0.35, 0.55, 0.78, 0.92, 1.0], face: "front" } },
    { id: "screen-glass", name: "Display Acrylic Lens", group: "Laser Cut", fabrication: "laser-cut", solid: screenGlass.move(0, 2, 0), color: "#ffffff", material: "glass", opacity: 0.08 },
    { id: "power-led", name: "Power Status LED", group: "Buy / Hardware", fabrication: "hardware", solid: powerLed.move(0, 2, 0), color: "#34f599", material: "glossy", emissive: "#22ff88", emissiveIntensity: 4.2 },
    { id: "tuning-gear", name: "Brass Tuning Gear", group: "CNC / Brass", fabrication: "cnc", solid: tuningGear, pos: [leftX, H / 2 + botY + 2, D / 2 - 3.6], color: "#cca052", material: "brass", motion: { type: "spin", axis: [0, 0, 1], rpm: 18, label: "Spin Tuning Gear" } },
    { id: "gear-dome", name: "Gear Window Lens", group: "Laser Cut", fabrication: "laser-cut", solid: gearDome.move(0, 2, 0), color: "#e4f2fa", material: "glass", opacity: 0.16 },
    { id: "tuning-wheel", name: "Knurled Tuning Dial", group: "3D Print", fabrication: "3d-print", solid: tuningWheel, pos: [W / 2 - 1.5, H / 2 + 10, 0], rot: [0, 0, 90], color: "#f06532", material: "pla", motion: { type: "spin", axis: [1, 0, 0], rpm: 16, label: "Tune Station", triggers: [{ targetPartId: "tuning-gear", mode: "follow", ratio: -1.35 }, { targetPartId: "screen-frame", mode: "follow", ratio: 1 }] } },
    { id: "vol-knob", name: "Brass Volume Knob", group: "CNC / Brass", fabrication: "cnc", solid: volKnob, pos: [rightX, H / 2 + botY + 2, D / 2 + 1.9], color: "#d1a554", material: "brass", motion: { type: "spin", axis: [0, 0, 1], rpm: 14, label: "Volume" } },
    { id: "carry-handle", name: "Swept Carry Handle", group: "CNC / Aluminum", fabrication: "cnc", solid: carryHandle, pos: [0, H - 10, 0], color: "#cfd6de", material: "metal", motion: { type: "hinge", axis: [1, 0, 0], pivot: [0, 0, 0], pivotSpace: "local", minDeg: -55, maxDeg: 55, label: "Tilt Carry Handle" } },
    { id: "antenna", name: "Telescopic Antenna", group: "Buy / Hardware", fabrication: "hardware", solid: antenna.move(0, 2, 0), color: "#cfd6de", material: "metal" },
    { id: "btn-power", name: "Power Key", group: "3D Print", fabrication: "3d-print", solid: btnPower, pos: [-30, H + 3.2, 0], color: "#f06532", material: "pla", label: "PWR", labelFace: "top", motion: { type: "slide", axis: [0, -1, 0], distance: 2.5, springBack: false, label: "Toggle Power", triggers: [{ targetPartId: "power-led", mode: "power" }, { targetPartId: "screen-frame", mode: "power" }, { targetPartId: "tuning-gear", mode: "spin" }] } },
    { id: "btn-band", name: "Band Key", group: "3D Print", fabrication: "3d-print", solid: btnBand, pos: [-16, H + 3.2, 0], color: "#156368", material: "pla", label: "FM", labelFace: "top", motion: { type: "slide", axis: [0, -1, 0], distance: 2.5, springBack: true, label: "Switch Band" } },
    { id: "btn-preset", name: "Stop / Mute Key", group: "3D Print", fabrication: "3d-print", solid: btnPreset, pos: [-2, H + 3.2, 0], color: "#232a30", material: "matte", label: "MUTE", labelFace: "top", motion: { type: "slide", axis: [0, -1, 0], distance: 2.5, springBack: true, label: "Mute", triggers: [{ targetPartId: "tuning-gear", mode: "stop" }, { targetPartId: "btn-power", mode: "release" }] } },
    { id: "feet", name: "Rubber Grip Feet", group: "Buy / Hardware", fabrication: "hardware", solid: feet, color: "#1e2328", material: "rubber" },
  ],
  build: {
    recommendedPrinter: "Bambu Lab A1 / Prusa MK4",
    hardware: [
      "4x M3x6 socket head cap screws",
      "1.3 in monochrome OLED + Si4732 radio DSP board + 3mm green LED",
      "USB-C breakout board + 3.5mm TRS stereo jack + 36mm micro speaker",
      "6mm brushed aluminum bent handle & telescopic whip antenna",
    ],
    notes: "Use Auto-Orient in Print Plate Layout: the chassis prints face-down at 0.16mm layer height with crisp chamfered pockets and zero front supports. Drag the orange side dial in Try it to watch the coupled brass gear and OLED frequency update live.",
    steps: [
      { title: "Prep chassis, emblem & feet", detail: "Inspect chamfered pockets, inlaid FIELD-01 emblem, USB-C/audio openings, and speaker grille; fit rubber grip feet underneath.", partIds: ["chassis", "title-emblem", "feet"] },
      { title: "Mount I/O ports, OLED & LED", detail: "Seat the USB-C port, 3.5mm headphone jack, OLED display, acrylic cover lens, power LED, and gear window lens.", partIds: ["usbc-port", "audio-jack", "screen-frame", "screen-glass", "power-led", "gear-dome"] },
      { title: "Install brass gear, dials & keys", detail: "Fit the brass tuning gear, knurled side tuning wheel, brass volume knob, and top mechanical keys.", partIds: ["tuning-gear", "tuning-wheel", "vol-knob", "btn-power", "btn-band", "btn-preset"] },
      { title: "Close rear cover & attach handle", detail: "Seat the DSP core, fasten the rear cover with 4x M3 bolts, and clip the spline-swept handle and antenna.", partIds: ["core", "back-plate", "rear-bolts", "carry-handle", "antenna"] },
    ],
  },
};
`.trim();
