# Afi

Afi is a voice and text assistant for your Mac. Press **⌥ Space**, say or type what you want, and Claude plans it and does it with tools on this Mac: the shell, VS Code, Claude Code, your browser, apps and the screen. Anything risky (shell commands that change things, AppleScript, writing files, Claude Code) shows an **Allow / Deny** card first.

See [ARCHITECTURE.md](ARCHITECTURE.md) for how it is built.

## Run it

1. **Sign in to the Claude API.** Afi uses the Claude API (billed to a Claude Console account, separate from claude.ai). The easiest way is a browser sign-in with Anthropic's CLI:

   ```bash
   brew install anthropics/tap/ant
   ```

   ```bash
   ant auth login
   ```

   Or set `ANTHROPIC_API_KEY` in the shell you start Afi from. (If you use Claude Code and it warns that its own `/login` is expiring, run `/login` there first, or Claude Code may switch to this Console sign-in and bill it.)

2. **Start Afi** from this folder:

   ```bash
   npm start
   ```

   A `✦ Afi` item appears in the menu bar and the overlay opens. Press **⌥ Space** any time to show or hide it, **Esc** to stop a task or hide.

3. **Voice (optional).** Speech-to-text runs locally with whisper.cpp:

   ```bash
   brew install whisper-cpp
   ```

   ```bash
   mkdir -p ~/.afi/models && curl -L -o ~/.afi/models/ggml-base.en.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin
   ```

   Then click 🎙, speak, and click ■. Without it, macOS Dictation in the text box (press Fn twice) works too. Turn on **Speak replies** in ⚙ to hear answers.

## macOS permissions

The first time Afi does certain things, macOS asks for permission for **Electron** (the app name while running from source). Allow them in System Settings › Privacy & Security:

- **Microphone**, for voice input.
- **Screen Recording**, for the `screenshot` tool. Without it, macOS quietly returns a picture of just the wallpaper, so if Afi says it sees an empty desktop, grant this and restart Afi.
- **Automation**, when it controls Terminal, Safari, Chrome and so on via AppleScript.
- **Accessibility**, if you ask it to type or click through System Events.

## Things to try

- "Open my afi project in VS Code"
- "What's taking up space in my Downloads folder?"
- "Ask Claude Code to add a test for the shell classifier in ~/workspace/afi"
- "What page am I on in Chrome? Summarise it" (needs Chrome › View › Developer › Allow JavaScript from Apple Events)
- "Open YouTube and search for lo-fi music"

## Development

```bash
npm run typecheck
```

```bash
npm run smoke
```

`npm run smoke` drives the agent loop with a scripted fake model (no network, no cost), checks that safe tools run directly and risky ones wait for Allow/Deny, then launches the app briefly to check the window loads and the hotkey registers.

### Adding a tool

Write a file in `src/main/tools/` with `defineTool({ name, description, schema, risk, summarize, run })` and add it to the `TOOLS` list in `src/main/tools/index.ts`. The agent loop, the confirmation gate and the UI pick it up with no other changes.

## Settings

Stored in `~/Library/Application Support/afi/settings.json`: model (default `claude-opus-5-5`), effort (default `medium`; raise it for harder tasks), hotkey, default folder, speak replies, and "run risky actions without asking" (off by default; leave it off).
