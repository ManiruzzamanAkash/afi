# Afi architecture

Afi is a small macOS assistant in the spirit of "Sky": press a hotkey, say or type what you want, and Claude plans and carries it out with tools on this Mac (shell, VS Code, Claude Code, the browser, apps, the screen).

## Stack

- **Electron + TypeScript.** One language end to end, first-class macOS hooks (global shortcuts, tray, always-on-top windows), and the official `@anthropic-ai/sdk`. Tauri would give a smaller binary, but the Node SDK and `child_process` make the tool layer far simpler.
- **React + Vite** for the overlay UI only.
- **Claude Opus 5.5** (`claude-opus-5-5`) as the planner, via a hand-written streaming loop on the Messages API in the main process. The tools must run on this Mac and risky calls need a human "yes" before they run, which is the case the manual loop is for. Server-side refusal fallbacks (`fallbacks: "default"`) are on.

## Shape

```
┌──────────── Overlay (renderer, React) ────────────┐
│ text box · mic button · transcript · confirm card │
└──────────────┬──────────────────────▲─────────────┘
       preload │ (narrow IPC bridge)  │ events
┌──────────────▼──────────────────────┴─────────────┐
│ main process                                       │
│  index.ts   tray, hotkey (⌥Space), window, IPC     │
│  agent.ts   Claude loop: stream → gate → run tools │
│  tools/     one file per tool, one registry        │
│  stt.ts     speech-to-text provider (whisper.cpp)  │
│  config.ts  settings in ~/Library/.../afi          │
└────────────────────────────────────────────────────┘
```

## Principles, and where they show up

- **One tool interface (SOLID: open/closed, interface segregation).** Every tool is `{ name, description, schema (zod), risk(input), run(input) }`. Adding a tool means one file plus one line in `tools/index.ts`; the agent loop never changes.
- **Safety is decided in one place.** `risk(input)` returns `safe` or `confirm`. The agent loop, not each tool, enforces it: a `confirm` call pauses and the overlay shows exactly what will run, with Allow / Deny. A denied call goes back to Claude as an error result so it can adapt. The shell tool treats a small allow-list of read-only commands as safe and everything else as `confirm`.
- **Dependency injection for the model.** The loop takes a `ModelClient`, so a scripted fake can drive it in tests without network or cost.
- **KISS.** No plugin framework, no database, no vector store. Conversation history lives in memory per session and is append-only (required for thinking blocks to stay valid).
- **DRY.** One `exec` helper (`tools/exec.ts`) runs every subprocess with a timeout and output cap; binaries are resolved once by absolute path (`bin.ts`), since an app launched from Finder has a minimal `PATH` and `code` is a shell alias here.
- **Secure renderer.** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, and a preload that exposes only the handful of calls the UI needs.

## Tools in v1

| Tool | What it does | Risk |
|---|---|---|
| `run_shell` | zsh command in a working dir | safe if read-only allow-listed, else confirm |
| `open_app` | launch or focus an app | safe |
| `open_url` | open a URL in the default or a named browser | safe |
| `browser_active_tab` | read URL + title of the front Safari/Chrome/Arc tab | safe |
| `vscode_open` | open a file or folder in VS Code | safe |
| `claude_code` | run Claude Code headless (`claude -p`) in a project folder | confirm |
| `screenshot` | capture the screen and show it to Claude | safe |
| `applescript` | run AppleScript (type, click menus, control apps) | confirm |
| `read_file` / `write_file` | read or write a text file | read safe, write confirm |
| `speak` | say text aloud with macOS `say` | safe |

## Voice

Speech-to-text is a small interface (`stt.ts`). The overlay records 16 kHz mono WAV; main transcribes it with local **whisper.cpp** (`whisper-cli`) when it is installed with a model. If it isn't, the mic button explains how to install it, and macOS Dictation (press Fn twice in the text box) works with no setup. Replies can be spoken with `say`.

## Deferred (next steps)

- Pixel-level mouse and keyboard control through Claude's computer-use toolset.
- Wake word ("Hey Afi") and streaming speech-to-text.
- Persistent memory across sessions, and per-tool "always allow" rules.
- Packaging as a signed `.app` with proper privacy usage strings.
