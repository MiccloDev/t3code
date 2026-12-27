export const SAMPLE_BREP_ENCLOSURE_SCRIPT = `
// Studio-01 CNC Machined Audio Interface (OpenCASCADE Analytic B-Rep + Hardware Library)
const W = cad.param("width", 104, { min: 88, max: 136, step: 2, label: "Chassis Width", unit: "mm" });
const D = cad.param("depth", 72, { min: 60, max: 96, step: 2, label: "Chassis Depth", unit: "mm" });
const H = cad.param("height", 30, { min: 24, max: 42, step: 2, label: "Chassis Height", unit: "mm" });
const edgeR = cad.param("fillet", 2.4, { min: 1.0, max: 4.0, step: 0.2, label: "Analytic Edge Fillet", unit: "mm" });

// 1. True OpenCASCADE B-Rep machined 6061 Aluminum unibody with REAL post-boolean edge fillets!
const topDialRecess = cad.brep.cylinder(15.5, 10, { axis: "y" }).move(W * 0.22, H / 2 - 1.5, 4);
const oledWell = cad.brep.roundedPlate([40, 22, 8], 3.2).rotate(90, 0, 0).move(-W * 0.18, H / 2 - 1.2, 4);
const frontJackCut = cad.brep.cylinder(4.2, 16, { axis: "z" }).move(-W * 0.28, -2, D / 2 - 3);
const frontJackCut2 = cad.brep.cylinder(4.2, 16, { axis: "z" }).move(-W * 0.14, -2, D / 2 - 3);
const usbcRearCut = cad.brep.roundedPlate([10.4, 4.4, 16], 1.8).move(W * 0.26, -2, -D / 2 + 3);

const unibody = cad.brep.box([W, H, D])
  .cut(topDialRecess, oledWell, frontJackCut, frontJackCut2, usbcRearCut)
  .fillet(edgeR)
  .alignBottom(2);

// 2. Analytic B-Rep turned brass master volume dial with filleted chamfered crown
const masterDial = cad.brep.cylinder(13.8, 12.5, { axis: "y", fillet: 1.6 })
  .cut(cad.brep.cylinder(1.5, 4, { axis: "y" }).move(0, 6.2, -9.2));

// 3. Analytic B-Rep anodized orange gain button + dark mute button
const gainBtn = cad.brep.roundedBox([13, 6.5, 11], 1.3);
const muteBtn = cad.brep.roundedBox([13, 6.5, 11], 1.3);

// 4. OLED Graphic Monitor + refractive acrylic top cover + emerald status LED
const oledPanel = cad.roundedPlate([38.2, 20.2, 1.8], 2.4, 0.2).rotate(-90, 0, 0).move(-W * 0.18, H + 0.1, 4);
const oledLens = cad.roundedPlate([39.0, 21.0, 1.0], 2.6, 0).rotate(-90, 0, 0).move(-W * 0.18, H + 1.4, 4);
const statusLed = cad.sphere(1.4, 20).move(0, H + 1.8, -14);

// 5. Standard millimeter off-the-shelf hardware from cad.lib
const jack1 = cad.lib.audioJack35().move(-W * 0.28, H / 2, D / 2 - 4.2);
const jack2 = cad.lib.audioJack35().move(-W * 0.14, H / 2, D / 2 - 4.2);
const usbc = cad.lib.usbcPort().rotate(0, 180, 0).move(W * 0.26, H / 2, -D / 2 + 3.2);

// 6. Four rubber desktop isolation feet resting flush at y = 0
const fx = W * 0.36;
const fz = D * 0.34;
const foot = cad.cylinder(6.0, 2.2, { bevel: 0.5, segments: 32 });
const feet = cad.union(
  foot.move(-fx, 1.1, -fz),
  foot.move(fx, 1.1, -fz),
  foot.move(-fx, 1.1, fz),
  foot.move(fx, 1.1, fz),
);

return {
  title: "Studio-01 CNC Audio DAC",
  summary: "True OpenCASCADE B-Rep machined aluminum DAC with post-boolean analytic edge fillets, turned brass master dial, graphic OLED monitor, cad.lib audio jacks & USB-C, and analytic NURBS STEP export.",
  fabrication: "cnc",
  parts: [
    { id: "unibody", name: "CNC 6061 Aluminum Unibody", group: "CNC / B-Rep", fabrication: "cnc", solid: unibody, color: "#d4dce4", material: "metal" },
    { id: "master-dial", name: "Turned Brass Master Dial", group: "CNC / B-Rep", fabrication: "cnc", solid: masterDial, pos: [W * 0.22, H + 5.0, 4], color: "#d4a954", material: "brass", motion: { type: "spin", axis: [0, 1, 0], rpm: 14, label: "Master Gain", triggers: [{ targetPartId: "oled-panel", mode: "follow", ratio: 1 }] } },
    { id: "gain-btn", name: "Phantom Power Key", group: "3D Print", fabrication: "3d-print", solid: gainBtn, pos: [-W * 0.22, H + 3.2, -18], color: "#f06532", material: "pla", label: "48V", labelFace: "top", motion: { type: "slide", axis: [0, -1, 0], distance: 2.2, springBack: false, label: "Toggle 48V", triggers: [{ targetPartId: "status-led", mode: "power" }, { targetPartId: "oled-panel", mode: "power" }] } },
    { id: "mute-btn", name: "Monitor Mute Key", group: "3D Print", fabrication: "3d-print", solid: muteBtn, pos: [-W * 0.05, H + 3.2, -18], color: "#232a30", material: "matte", label: "DIM", labelFace: "top", motion: { type: "slide", axis: [0, -1, 0], distance: 2.2, springBack: true, label: "Dim Output" } },
    { id: "oled-panel", name: "OLED Level Display", group: "Buy / Hardware", fabrication: "hardware", solid: oledPanel, color: "#11161c", material: "glossy", display: { kind: "oled", title: "STUDIO-01 · DAC", value: "96.0", subtitle: "kHz · 24-BIT", accentColor: "#38f5b8", bars: [0.4, 0.7, 0.85, 0.95, 0.6], face: "top" } },
    { id: "oled-lens", name: "Sapphire Display Window", group: "Laser Cut", fabrication: "laser-cut", solid: oledLens, color: "#ffffff", material: "glass", opacity: 0.08 },
    { id: "status-led", name: "48V Status LED", group: "Buy / Hardware", fabrication: "hardware", solid: statusLed, color: "#34f599", material: "glossy", emissive: "#22ff88", emissiveIntensity: 4.2 },
    { id: "jack-l", name: "3.5mm Headphone Out", group: "Buy / Hardware", fabrication: "hardware", solid: jack1, color: "#c9a050", material: "brass" },
    { id: "jack-r", name: "3.5mm Line Out", group: "Buy / Hardware", fabrication: "hardware", solid: jack2, color: "#c9a050", material: "brass" },
    { id: "usbc", name: "USB-C Host Port", group: "Buy / Hardware", fabrication: "hardware", solid: usbc, color: "#c2cbd4", material: "metal" },
    { id: "feet", name: "Silicone Isolation Feet", group: "Buy / Hardware", fabrication: "hardware", solid: feet, color: "#1d2227", material: "rubber" },
  ],
  build: {
    recommendedPrinter: "Bambu Lab A1 / 3-Axis CNC Mill",
    hardware: [
      "CNC 6061-T6 aluminum billet (110x80x35mm)",
      "2x 3.5mm TRS stereo panel jacks + 1x USB-C receptacle",
      "1.3 in monochrome OLED + rotary encoder + 3mm green LED",
    ],
    notes: "Built with true OpenCASCADE analytic B-Rep fillets: click STEP (Analytic B-Rep) in Build it to export smooth CYLINDRICAL_SURFACE and TOROIDAL_SURFACE NURBS geometry for Fusion 360 / CAM.",
    steps: [
      { title: "CNC machine aluminum unibody", detail: "Mill outer profile, dial bore, OLED pocket, and analytic edge fillets; bead-blast and clear-anodize.", partIds: ["unibody", "feet"] },
      { title: "Mount I/O ports & OLED display", detail: "Seat both 3.5mm TRS jacks, rear USB-C port, OLED panel, sapphire cover lens, and 48V status LED.", partIds: ["jack-l", "jack-r", "usbc", "oled-panel", "oled-lens", "status-led"] },
      { title: "Install brass master dial & keys", detail: "Fit turned brass master dial onto the encoder shaft and seat tactile 48V/DIM keycaps.", partIds: ["master-dial", "gain-btn", "mute-btn"] },
    ],
  },
};
`.trim();
