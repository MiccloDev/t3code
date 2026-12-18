# SnapShots

Capture any window on your desktop—along with its app name, window title, and accessibility text/controls—and attach it directly to your current draft so agents can reason about what's on screen.

Available in the desktop app on **macOS**, **Windows**, and **Linux (Wayland)** (X11 is not supported). Off by default.

## Setup and usage

1. Enable **Settings → SnapShots** and complete the platform permission and shortcut steps.
   - **macOS**: Requires Screen Recording (and Accessibility only if **Include app text** is enabled).
   - **Windows**: No extra permissions required.
   - **Linux (Wayland)**: Uses a compositor-specific helper/extension (see below).
2. Switch to any window and press the shortcut (default on macOS/Windows: **both Shift keys together**). T3 Code attaches the capture to your active draft (or starts a new draft) and brings itself to the front.

- **Include app text**: Toggle in **Settings → SnapShots** to include or omit accessibility tree data (not every app exposes document/terminal contents; slow apps fall back to screenshot-only).
- **Sound, flash, and animation**: Each can be toggled independently in Settings.
- **Customize shortcut**: Pick a modifier pair (macOS/Windows) or key chord in Settings (Linux uses key chords only).

## MiccloDive

In desktop chat, choose a model that accepts images. Select **MiccloDive** (the monitor icon beside the paperclip), pick a window and type or dictate as usual. For example, ask “What does this error mean?” or “Show me where to change the font.”

While the preview is on, each normal chat message includes a fresh screenshot of the selected window. The image goes to your selected provider and stays in chat like other attachments. Review the window for private content before sending. No window audio is captured. The browser version lets you add a still image manually with **Attach frame**.

On Windows, the model can point to a control or propose a sequence of actions when you ask it to do something. Keep the shared window visible beside T3 to see the blue pointer. If another window covers the target, uncover it within 30 seconds to see the pointer.

Review the numbered steps before choosing **Approve all steps**. For example, one approval can run **2 → + → 2 → =** in Calculator. Select a step and click the preview to correct its target. For a single action, choose **Approve step**. Choose **Reject** to cancel the whole proposal. To request typing, quote the exact text, such as `Type "Project notes"`. T3 runs up to 16 reviewed actions in the same window. Press **Esc** to interrupt. If the window loses focus or a target is covered, check what already ran before asking to continue. Send another message when the next action depends on a new screen.

Select **Stop preview** or switch chats to stop sharing. On Windows with control available you can also press **Esc** twice quickly. Stopping leaves earlier screenshots in the conversation.

### Run a task on Windows

In an idle desktop chat with one image-capable model selected, type or dictate a request starting with **MiccloDive,**. You can skip the monitor button.

- `MiccloDive, find the next appointment in Calendar and summarize it.`
- `MiccloDive, search for "Project notes" and open the matching document.`
- `MiccloDive, show me where to change the zoom level.`

Choose a window to approve the task, or choose **Open an installed app** and select the app. If several windows could match, pick the one you want. Keep it visible. Approval covers one window, up to 16 actions or three minutes. Press **Esc** once or select **Stop preview** to stop a running task.

MiccloDive can point, click, double-click, scroll, press Tab, Enter or Escape, and type the first double-quoted phrase in your request (up to 160 characters). It sends a screenshot to your selected model at the start and after each automatic action. Those screenshots stay in chat.

Supervise the task. The model is instructed to pause for confirmation before consequential actions such as sending a message or deleting a file. It can misidentify a control. Use the monitor button and review each proposal if you need to check actions before they run. Never put passwords or secrets in a task.

## Linux Wayland desktops

- **GNOME**: Installs the per-user **T3 Code SnapShots** extension (sign out and back in once to enable it; revoke via GNOME Extensions).
- **KDE Plasma 6**: Installs the bundled capture helper (manage shortcuts in **System Settings → Keyboard → Shortcuts**; remove via **Manage capture → Access → Advanced**).
- **Hyprland / Omarchy**: Installs the helper and previews the exact config binding before saving a backup and reloading (approve screen-sharing if prompted).
- **Niri**: Previews, validates, and adds the binding to your Niri config (requires `gdbus`).
- **Other Wayland desktops**: Uses the screenshot portal or falls back to a manual window picker (without accessibility data). XWayland windows inside Wayland are supported.
