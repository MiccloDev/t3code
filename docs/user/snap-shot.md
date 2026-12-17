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

## Watch a window

Select **Watch a window** beside the paperclip in chat and choose a window on this device. The preview stays local and has no audio. Choose **Attach frame** to add a still image to the draft, then type or dictate your question. The image follows the same upload rules as other attachments, including when connected to a remote environment.

Select **Stop preview** or switch chats to stop watching. Stopping leaves any attached images in the draft. Remove them individually if you no longer need them.

### Use the desktop assistant

In the desktop app, start Ollama on this computer with a local vision model installed. Open a window preview, choose **Desktop assistant**, select a model, and enter a task. **Start** sends the first frame and subsequent changes to local Ollama. The assistant keeps up to six observations for review in the preview. These images stay separate from your chat unless you choose **Attach frame**.

- **Watch** answers a question as the window changes.
- **Guide** suggests the next step. On Windows, bring the selected window to the front to see the pointer.
- **Control** on Windows proposes one click, double-click, scroll, key press, or text entry at a time. For typing, put the exact text in double quotes, such as `Type "Project notes"`.
- **Collaborate** adds spoken feedback when a local system voice is available. Use the microphone to interrupt and give another instruction. Dictation uses your T3 voice settings, which may send audio to a separate transcription service.

Check the proposed action and its target. Models can miss small controls. Click the review image to correct the target, then choose **Approve step** or **Reject**. Approval brings the selected window to the front. If the window changes or the 30-second approval expires, start again.

Use **Pause** to stop analysis while keeping the preview. On Windows with control available, press **Esc** twice quickly to interrupt from another window. Closing the preview clears the observation history.

## Linux Wayland desktops

- **GNOME**: Installs the per-user **T3 Code SnapShots** extension (sign out and back in once to enable it; revoke via GNOME Extensions).
- **KDE Plasma 6**: Installs the bundled capture helper (manage shortcuts in **System Settings → Keyboard → Shortcuts**; remove via **Manage capture → Access → Advanced**).
- **Hyprland / Omarchy**: Installs the helper and previews the exact config binding before saving a backup and reloading (approve screen-sharing if prompted).
- **Niri**: Previews, validates, and adds the binding to your Niri config (requires `gdbus`).
- **Other Wayland desktops**: Uses the screenshot portal or falls back to a manual window picker (without accessibility data). XWayland windows inside Wayland are supported.
