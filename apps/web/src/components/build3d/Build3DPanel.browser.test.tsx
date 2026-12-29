import { RegistryProvider } from "@effect/atom-react";
import type { DesktopBridge } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render, stubGlobal } from "../../../test/render";
import "../../index.css";
import { Build3DPanel } from "./Build3DPanel";
import { buildAssemblyScene, compileBuild3DModelAsync } from "./build3dGeometry";
import { extractBuild3DRevisions } from "./build3dSchema";

vi.mock(import("./build3dGeometry"), { spy: true });

const bracketScript = (title: string, solid = "cad.box([width, 10, 20])") => `
const width = cad.param("width", 40, { min: 20, max: 80, step: 10, label: "Width", unit: "mm" });
return { title: "${title} " + width, parts: [{ id: "base", name: "Base", solid: ${solid} }] };`;

/** The panel after an agent posted each message. */
const panelWithMessages = (...texts: ReadonlyArray<string>) => (
  <div className="h-screen w-full">
    <Build3DPanel
      revisions={extractBuild3DRevisions(
        texts.map((text, index) => ({ id: `message-${index}`, role: "assistant", text })),
      )}
      isAgentWorking={false}
    />
  </div>
);

const panelWithScripts = (...scripts: ReadonlyArray<string>) =>
  panelWithMessages(...scripts.map((script) => `\`\`\`t3-cad\n${script}\n\`\`\``));

/** A JSON build with `count` boxes, as far as an agent has written it. */
const unfinishedBoxes = (title: string, count: number) => {
  const boxes = Array.from({ length: count }, (_, index) =>
    JSON.stringify({
      id: `box-${index}`,
      name: `Box ${index}`,
      shape: "box",
      size: [20, 10, 20],
      position: [index * 25, 5, 0],
      color: "#f56a35",
    }),
  );
  return `\`\`\`t3-3d\n{"title":"${title}","parts":[${boxes.join(",")}`;
};
const finishedBoxes = (title: string, count: number) =>
  `${unfinishedBoxes(title, count)}]}\n\`\`\``;

/** The panel with a sample open, and shorthands for its buttons and menus. */
async function openSample(name: string) {
  await using setup = new AsyncDisposableStack();
  const screen = setup.use(
    await render(
      <RegistryProvider>
        <div className="h-screen w-full">
          <Build3DPanel revisions={[]} isAgentWorking={false} />
        </div>
      </RegistryProvider>,
    ),
  );
  const click = (label: string) => screen.getByRole("button", { name: label, exact: true }).click();
  const check = async (label: string) => {
    await click("More");
    await screen.getByRole("menuitemradio", { name: label, exact: true }).click();
  };
  await click(name);
  await expect.element(screen.getByRole("button", { name: /DFM:/ })).toBeVisible();
  const held = setup.move();
  return { screen, click, check, [Symbol.asyncDispose]: () => held.disposeAsync() };
}

it("opens a part and shows its overhangs in Try it", async () => {
  await using panel = await openSample("Load sample: Pocket Cassette Player");
  await panel.click("Try it");
  await panel.click("Open Cassette Door");
  await panel.check("Overhangs");
  await expect.element(panel.screen.getByText(/>45°:/)).toBeVisible();
  await panel.click("Restart");
});

it("supports Build it trays, print plate overhangs, and assembly steps", async () => {
  await using panel = await openSample("Load sample: Pocket Cassette Player");
  await panel.click("Build it");
  await expect.element(panel.screen.getByText("3D Print", { exact: true }).first()).toBeVisible();
  await panel.click("Print plate");
  await expect
    .element(panel.screen.getByRole("combobox", { name: "3D printer profile" }))
    .toBeVisible();
  await panel.click("Overhangs");
  await expect.element(panel.screen.getByText(/Plate >45°:/)).toBeVisible();
  await panel.click("Assembly");
  await expect.element(panel.screen.getByText("1 / 4", { exact: true })).toBeVisible();
});

it("compiles a CAD script and offers its measurements, sliders and code in the Editor", async () => {
  await using panel = await openSample("Load CAD sample: Field-01 Pocket Radio");
  const { screen, click } = panel;
  await expect.element(screen.getByText("Field-01 Pocket Radio", { exact: true })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "DFM: OK", exact: true })).toBeVisible();
  await click("Move");
  await click("Section");
  await click("Center of Gravity");
  await expect.element(screen.getByText(/Mass:/).first()).toBeVisible();
  await click("Customize");
  await expect.element(screen.getByText("Parametric Customizer", { exact: true })).toBeVisible();
  await click("Code");
  await expect
    .element(screen.getByRole("textbox", { name: "Manifold CAD script source" }))
    .toBeVisible();
});

it("checks a CAD build's clearances and wall thickness in Try it", async () => {
  await using panel = await openSample("Load CAD sample: Field-01 Pocket Radio");
  await panel.click("Try it");
  await panel.click("Sound");
  await panel.check("Clearance");
  await expect.element(panel.screen.getByText(/Min gap/)).toBeVisible();
  await panel.check("Thickness");
  await expect.element(panel.screen.getByText(/Min .*Median/)).toBeVisible();
});

it("plays a CAD build's print layer by layer, draws it and offers its files in Build it", async () => {
  await using panel = await openSample("Load CAD sample: Field-01 Pocket Radio");
  const { screen, click } = panel;
  await click("Build it");
  await click("Print plate");
  await click("Layers");
  await expect.element(screen.getByText(/Layer /).first()).toBeVisible();
  await click("Play Print");
  await click("Pause Print");
  await click("Drawing");
  await expect.element(screen.getByRole("img", { name: /Blueprint/ })).toBeVisible();
  await click("Download");
  await expect
    .element(screen.getByRole("menuitem", { name: "STEP (.step)", exact: true }))
    .toBeVisible();
});

it("opens the print plate in the slicer that was used last, and says when it does not start", async () => {
  const open = vi.fn<NonNullable<DesktopBridge["slicers"]>["open"]>().mockResolvedValue(true);
  const slicers = { find: async () => ["bambu-studio", "orca-slicer"], open };
  using _bridge = stubGlobal("desktopBridge", { slicers });
  await using panel = await openSample("Load sample: Pocket Cassette Player");
  const { screen, click } = panel;
  await click("Build it");
  await click("Print plate");
  await expect
    .element(screen.getByRole("button", { name: "Open in Bambu Studio", exact: true }))
    .toBeVisible();
  await click("Choose slicer");
  await page.getByRole("menuitem", { name: "OrcaSlicer", exact: true }).click();
  await expect
    .element(screen.getByRole("status"))
    .toMatchTextContent("Sent mixtape-c60-plate-1.3mf to OrcaSlicer");
  expect(open).toHaveBeenCalledExactlyOnceWith({
    slicer: "orca-slicer",
    name: "mixtape-c60-plate-1",
    model: expect.any(Uint8Array),
  });

  open.mockResolvedValue(false);
  await click("Open in OrcaSlicer");
  await expect.element(screen.getByRole("status")).toMatchTextContent("OrcaSlicer did not start");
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
  const photoRender = screen.getByRole("button", { name: "Photo Render", exact: true });
  const photoStatus = screen.getByText(/Photo Render(\.\.\.| ·| needs)/);
  await photoRender.click();
  await expect.element(photoStatus).toBeVisible();
  await photoRender.click();
  await expect.element(photoStatus).not.toBeInTheDocument();
});

it("keeps the model and its editors open while a CAD change builds or fails", async () => {
  await using screen = await render(panelWithScripts(bracketScript("Bracket")));
  const click = (name: string) => screen.getByRole("button", { name, exact: true }).click();
  const code = screen.getByRole("textbox", { name: "Manifold CAD script source" });
  await expect.element(screen.getByText("Bracket 40", { exact: true })).toBeVisible();
  const canvas = screen.container.querySelector("canvas");

  await click("Customize");
  await screen.getByRole("slider", { name: "Width" }).fill("60");
  await expect.element(screen.getByText("Bracket 60", { exact: true })).toBeVisible();

  await click("Code");
  await code.fill("return missingShape;");
  await click("Run");
  await expect.element(screen.getByRole("alert")).toMatchTextContent("missingShape");
  await expect.element(screen.getByText("Bracket 60", { exact: true })).toBeVisible();
  await expect.element(code).toBeVisible();

  await click("Revert");
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();

  // The agent changes the build itself, first with a script that is still building.
  vi.mocked(compileBuild3DModelAsync).mockReturnValueOnce(new Promise(() => {}));
  await screen.rerender(panelWithScripts(bracketScript("Shelf")));
  await expect.element(screen.getByText("Updating…", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Bracket 60", { exact: true })).toBeVisible();
  await screen.rerender(panelWithScripts(bracketScript("Rack")));
  await expect.element(screen.getByText("Rack 40", { exact: true })).toBeVisible();
  expect(screen.container.querySelector("canvas")).toBe(canvas);
});

it("shows a new version over edits to the last one, and offers the others when it fails", async () => {
  const first = bracketScript("First");
  const second = bracketScript("Second");
  await using screen = await render(panelWithScripts(first));
  const click = (name: string) => screen.getByRole("button", { name, exact: true }).click();
  await click("Code");
  await screen
    .getByRole("textbox", { name: "Manifold CAD script source" })
    .fill(bracketScript("Edited"));
  await click("Run");
  await expect.element(screen.getByText("Edited 40", { exact: true })).toBeVisible();

  await screen.rerender(panelWithScripts(first, second));
  await expect.element(screen.getByText("Second 40", { exact: true })).toBeVisible();

  await screen.rerender(panelWithScripts(first, second, bracketScript("Third", "missingShape")));
  await expect.element(screen.getByText(/missingShape/)).toBeVisible();
  await click("v1");
  await expect.element(screen.getByText("Edited 40", { exact: true })).toBeVisible();
});

it("follows a JSON build in one view as an agent writes it, and builds it again only when it changes", async () => {
  await using screen = await render(panelWithMessages(finishedBoxes("Shelf", 1)));
  await expect.element(screen.getByText("Shelf", { exact: true })).toBeVisible();
  const canvas = screen.container.querySelector("canvas");
  await screen.getByRole("button", { name: "Parts", exact: true }).click();

  const messages = (last: string) => panelWithMessages(finishedBoxes("Shelf", 1), last);
  await screen.rerender(messages(unfinishedBoxes("Rack", 2)));
  await expect.element(screen.getByText("Parts (2)", { exact: true })).toBeVisible();
  await screen.rerender(messages(unfinishedBoxes("Rack", 3)));
  await expect.element(screen.getByText("Parts (3)", { exact: true })).toBeVisible();

  vi.mocked(buildAssemblyScene).mockClear();
  await screen.rerender(messages(finishedBoxes("Rack", 3)));
  await screen.rerender(messages(`${finishedBoxes("Rack", 3)}\nShall I add a fourth?`));
  await expect.element(screen.getByText("Streaming", { exact: true })).not.toBeInTheDocument();
  expect(buildAssemblyScene).not.toHaveBeenCalled();
  expect(screen.container.querySelector("canvas")).toBe(canvas);
});

it("gets its view ready while the engine works, and draws from the description what it refuses", async () => {
  const compiled = Promise.withResolvers<Awaited<ReturnType<typeof compileBuild3DModelAsync>>>();
  vi.mocked(compileBuild3DModelAsync).mockReturnValueOnce(compiled.promise);
  await using screen = await render(panelWithMessages(finishedBoxes("Refused", 2)));
  await expect.element(screen.getByText(/^Compiling/)).toBeVisible();
  const canvas = screen.container.querySelector("canvas");
  expect(canvas).not.toBeNull();

  compiled.resolve({
    ok: false,
    error: "refused",
    spec: null,
    parts: [],
    meshesByPartId: new Map(),
    massProperties: null,
  });
  await expect.element(screen.getByText("Refused", { exact: true })).toBeVisible();
  expect(screen.container.querySelector("canvas")).toBe(canvas);
});
