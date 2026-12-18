// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- Windows Start menu discovery runs only for an explicit local task.
import * as NodeChildProcess from "node:child_process";
import type { ContextMenuItem } from "@t3tools/contracts";
import type { DesktopCapturerSource } from "electron";

type StartApp = { name: string; id: string };

export function parseStartApps(json: string): StartApp[] {
  const entries: unknown = JSON.parse(json.replace(/^\uFEFF/, ""));
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((row) => {
    if (
      !row ||
      typeof row.Name !== "string" ||
      typeof row.AppID !== "string" ||
      !row.Name.trim() ||
      !row.AppID.trim() ||
      /[\u0000-\u001f"/,]/.test(row.AppID) ||
      (/[\\:]/.test(row.AppID) && !/^(?:\{[\da-f-]{36}\}|[a-z]:)\\[^:]+$/i.test(row.AppID)) ||
      row.AppID.split("\\").includes("..")
    )
      return [];
    return [{ name: row.Name, id: row.AppID }];
  });
}

export function startApps() {
  return new Promise<StartApp[]>((resolve) => {
    NodeChildProcess.execFile(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "[Console]::OutputEncoding = [Text.Encoding]::UTF8; ConvertTo-Json -Compress -InputObject @(Get-StartApps | Sort-Object Name)",
      ],
      { windowsHide: true, timeout: 4000 },
      (err, json) => {
        if (err) return resolve([]);
        try {
          resolve(parseStartApps(json));
        } catch {
          resolve([]);
        }
      },
    );
  });
}

export function matchTaskApp(name: string, goal: string) {
  const words = goal.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const title = name.toLowerCase();
  return words.reduce(
    (score, word) => score + (word.length > 2 && title.includes(word) ? word.length : 0),
    0,
  );
}

export function installedAppMenu(apps: readonly StartApp[], goal: string) {
  const groups = new Map<string, ContextMenuItem[]>();
  const matches: ContextMenuItem[] = [];
  for (const [index, app] of apps.entries()) {
    const label = app.name.replace(/[\r\n\t]/g, " ").slice(0, 110);
    const item = { id: "app-" + index, label };
    if (matches.length < 5 && matchTaskApp(app.name, goal) > 0) {
      matches.push(item);
      continue;
    }
    const letter = label.charAt(0).toUpperCase();
    const key = /^[A-Z]$/.test(letter) ? letter : "#";
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  return [
    ...matches,
    ...Array.from(groups.keys())
      .sort()
      .map((label, index) => ({
        id: "letter-" + label,
        label,
        children: groups.get(label)!,
        separatorBefore: index === 0 && matches.length > 0,
      })),
  ];
}

export async function launchStartApp(
  app: StartApp,
  before: readonly DesktopCapturerSource[],
  list: () => Promise<DesktopCapturerSource[]>,
  alive: () => boolean,
) {
  // Only IDs from this invocation of Get-StartApps may reach Explorer.
  const launched = await new Promise<boolean>((resolve) => {
    const child = NodeChildProcess.spawn("explorer.exe", ["shell:AppsFolder\\" + app.id], {
      windowsHide: true,
      stdio: "ignore",
    });
    child.once("spawn", () => resolve(true));
    child.once("error", () => resolve(false));
  });
  if (!launched) return;
  for (let i = 0; i < 16 && alive(); i++) {
    await new Promise<void>((resolve) => setTimeout(resolve, 350));
    const current = await list();
    const fresh = current.filter(
      (item) => !before.some((old) => old.id === item.id) && item.name.trim(),
    );
    if (fresh.length === 1 && fresh[0]!.name.toLowerCase().includes(app.name.toLowerCase()))
      return fresh[0];
  }
}
