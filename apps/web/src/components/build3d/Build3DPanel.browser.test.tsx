import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import "../../index.css";
import { Build3DPanel } from "./Build3DPanel";

it("supports Editor CAD tools, Try it motion, and Overhangs", async () => {
  await using screen = await render(
    <div className="h-screen w-full">
      <Build3DPanel revisions={[]} isAgentWorking={false} />
    </div>,
  );
  const click = (name: string) => screen.getByRole("button", { name, exact: true }).click();
  await click("Load sample: Pocket Cassette Player");
  await expect.element(screen.getByRole("button", { name: /DFM:/ })).toBeVisible();
  await click("Move");
  await click("Section");
  await click("Try it");
  await click("Open Cassette Door");
  await click("Overhangs");
  await expect.element(screen.getByText(/>45°:/)).toBeVisible();
  await click("Reset");
  await click("Editor");
  await expect
    .element(screen.getByText("Open Cassette Door", { exact: true }))
    .not.toBeInTheDocument();
});

it("supports Build it trays, print plate overhangs, and assembly steps", async () => {
  await using screen = await render(
    <div className="h-screen w-full">
      <Build3DPanel revisions={[]} isAgentWorking={false} />
    </div>,
  );
  const click = (name: string) => screen.getByRole("button", { name, exact: true }).click();
  await click("Load sample: Pocket Cassette Player");
  await click("Build it");
  await expect.element(screen.getByText("3D Print", { exact: true }).first()).toBeVisible();
  await click("3D Print Plate Layout");
  await expect.element(screen.getByRole("combobox", { name: "3D printer profile" })).toBeVisible();
  await click("Overhangs");
  await expect.element(screen.getByText(/Plate >45°:/)).toBeVisible();
  await click("Assembly Steps");
  await expect.element(screen.getByText("1 / 4", { exact: true })).toBeVisible();
});

it("compiles and renders programmatic t3-cad Manifold builds with Customize sliders, Code editor, CoG, Clearance, Thickness, Layers, Technical Drawing and ViewCube", async () => {
  await using screen = await render(
    <div className="h-screen w-full">
      <Build3DPanel revisions={[]} isAgentWorking={false} />
    </div>,
  );
  const click = (name: string) => screen.getByRole("button", { name, exact: true }).click();
  await click("Load CAD sample: Field-01 Pocket Radio");
  await expect.element(screen.getByText("Field-01 Pocket Radio", { exact: true })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "DFM: OK", exact: true })).toBeVisible();
  await click("Center of Gravity");
  await expect.element(screen.getByText(/Mass:/).first()).toBeVisible();
  await click("Customize");
  await expect.element(screen.getByText("Parametric Customizer", { exact: true })).toBeVisible();
  await click("Code");
  await expect
    .element(screen.getByRole("textbox", { name: "Manifold CAD script source" }))
    .toBeVisible();
  await click("Code");
  await click("Try it");
  await click("Sound");
  await click("Clearance");
  await expect.element(screen.getByText(/Min gap/).first()).toBeVisible();
  await click("Thickness");
  await expect.element(screen.getByText(/Min /).first()).toBeVisible();
  await click("Reset");
  await click("Build it");
  await expect
    .element(screen.getByRole("button", { name: "G-Code (.gcode)", exact: true }))
    .toBeVisible();
  await click("3D Print Plate Layout");
  await click("Layers");
  await expect.element(screen.getByText(/Layer /).first()).toBeVisible();
  await click("Play Print");
  await expect
    .element(screen.getByRole("button", { name: "Pause Print", exact: true }))
    .toBeVisible();
  await click("Pause Print");
  await click("Technical Drawing");
  await expect
    .element(screen.getByRole("button", { name: "Download Blueprint (SVG)", exact: true }))
    .toBeVisible();
});

it("compiles and renders lazy OpenCASCADE B-Rep cad.brep builds with analytic edge fillets and GPU Photo Render", async () => {
  await using screen = await render(
    <div className="h-screen w-full">
      <Build3DPanel revisions={[]} isAgentWorking={false} />
    </div>,
  );
  await screen
    .getByRole("button", { name: "Load B-Rep sample: Studio-01 CNC Audio DAC", exact: true })
    .click();
  await expect.element(screen.getByText("Studio-01 CNC Audio DAC", { exact: true })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "DFM: OK", exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Photo Render", exact: true }).click();
  await expect.element(screen.getByText(/Path-Tracing|Photo Render ·/).first()).toBeVisible();
  await screen.getByRole("button", { name: "Photo Render", exact: true }).click();
});
