# Built-in browser

T3 Code includes a built-in preview browser beside your conversation so you and your agents can inspect local dev servers, annotate UI issues, record flows, and test web apps without leaving the thread.

## Open and navigate

- Open the right panel in a thread and choose **Browser** (or click a running dev server in the thread's **Servers** list).
- **Local vs. remote**: The desktop app can render tabs locally. On web, mobile, or remote environments, tabs stream from the host's headless Chromium (~120 MB one-time download; see [Browser host setup](./remote-access.md#browser-host-setup)). On desktop, tabs you open for a remote environment can also load locally over the [preview tunnel](./remote-access.md#browser-on-a-remote-environment).
- **Windows desktop with Chrome installed**: The local Browser panel uses installed Google Chrome with separate, persistent T3 profiles. Sign into websites inside the panel. It does not use your regular Chrome profiles or show Chrome's account and Sync controls.
- **Find on page**: Press `mod+f` inside a desktop browser tab (or use its **⋮** menu if the page intercepts `mod+f`).
- **Default browser (macOS)**: You can set the desktop app as your [default web browser](./default-browser.md).

## Profiles, viewports, and settings

Configure defaults in **Settings → Browser**:

- **Browser profiles**: Maintain separate cookie/storage profiles and set a **Default browser profile**. Desktop users can copy signed-in cookies from Chrome, Safari, Firefox, Zen, or Helium ([Import browser sessions](./browser-import.md)).
- **Viewport, zoom & appearance**: Set **Default browser viewport** (fill, freeform, or phone/tablet presets with portrait/landscape rotation), **Default browser zoom**, and **Default browser appearance** (system/light/dark).
- **Links & search**: Configure **Open links in** and **Search engine**.

## Pick elements, annotate, and record

- **Element picker & annotations**: Pick elements or annotate regions on the page to attach them directly into the composer as inline context chips.
- **Screen recordings**: Record browser interactions directly from the tab toolbar. Configure **Browser recording frame rate**, **Show key presses in recordings**, and **Show mouse presses in recordings** in **Settings → Browser**.

## Agent browser access

Agents can open tabs, navigate, click, type, inspect accessibility snapshots, and take screenshots using T3 Code's `preview_*` tools.

- Toggle **Settings → Browser → Agent browser access** (per environment or project override; takes effect when the next agent session starts).
- **Floating preview**: By default, agent-opened tabs float over chat, and closing the right panel floats its browser tab (**Settings → Browser → Auto-show floating preview**). Turn this off to open agent tabs in the right panel instead and to close the panel without a float.
- **Take control**: Click **Take control** before interacting with an agent's tab, and release control when you want the agent to resume.

## Use regular Chrome from T3 (Windows preview)

The optional T3 Code Tab Sharing extension uses your regular signed-in Chrome profile without importing cookies. It is separate from the built-in Browser panel.

1. From a T3 Code source checkout, run `powershell -File apps/chrome-extension/install-windows.ps1`. Open `chrome://extensions`, enable **Developer mode**, then **Load unpacked** and select the folder printed by the script.
2. Copy the extension ID from Chrome. Run `powershell -File apps/chrome-extension/install-windows.ps1 -ExtensionId <id>` to register the local helper. This requires Node.js 24 or later.
3. In PowerShell, set `$env:T3CODE_CHROME_TAB_BRIDGE = '1'` and start `vp run dev:desktop` from that shell. Use one opted-in Desktop instance at a time.

**Work in the background:** In the extension, turn on **Let T3 open its own tab group**. Ask a local Desktop thread to **use Chrome** and give it an HTTP or HTTPS URL. It opens a background tab without asking. To let the thread read or interact with the page, approve the site once, or choose **Allow all sites** in the extension if you want to skip site-by-site approval. The agent only controls tabs it opened; moving one out of the group transfers it back to you. Unapproved redirects aren't read or operated. Remove a site or turn off the checkbox to revoke background access.

**Share an existing tab:** Copy a local thread link from Desktop. Open the extension on the tab you want to share, paste the link, and click **Share this tab**. **Take control** pauses access. **Disconnect**, navigation, closing the tab, or 15 minutes ends the share.

On background tabs, agents can capture screenshots without bringing the tab forward. Chrome displays its debugger warning during capture. Use **Enable file uploads and page JavaScript** only when you need to select a local file or run code against an approved page. JavaScript can access and change signed-in page data. For sign-in, use **Pause agent access for sign-in**, enter your password yourself in Chrome, then turn pause off. Manual sharing of an existing tab still supports text, click, and ordinary typing only. A remote environment cannot connect to the extension; a paired client that can drive the selected local thread can still interact with it. Content read by the agent can be sent to its model provider.

To uninstall, remove the extension in Chrome, delete the `com.t3code.chrome_tab` key under `HKCU\Software\Google\Chrome\NativeMessagingHosts`, and delete the `T3CodeChromeBridge` folder in `%LOCALAPPDATA%`.
