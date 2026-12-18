import { expect, it } from "vite-plus/test";
import { installedAppMenu, parseStartApps } from "./WindowTaskApps.ts";

it("offers installed apps by name and returns only menu indexes", () => {
  const apps = parseStartApps(
    JSON.stringify([
      { Name: "Editor", AppID: "{12345678-1234-1234-1234-123456789012}\\Editor.exe" },
      { Name: "Calendar", AppID: "Example.Calendar!App" },
      { Name: "Invalid", AppID: "..\\something" },
      { Name: "Unknown", AppID: "https://example.org" },
    ]),
  );
  expect(apps).toHaveLength(2);
  const items = installedAppMenu(apps, "Find an event in Calendar");
  expect(items[0]).toEqual({ id: "app-1", label: "Calendar" });
  expect(items[1]).toMatchObject({ label: "E", children: [{ id: "app-0", label: "Editor" }] });
});
