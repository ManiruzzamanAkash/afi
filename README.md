# Afi

Afi is a voice and text assistant for your Mac. Press **⌥ Space**, say or type what you want, and Claude plans it and does it with tools on this Mac: the shell, VS Code, Claude Code, your browser, apps and the screen. Anything risky (shell commands that change things, AppleScript, writing files, Claude Code) shows an **Allow / Deny** card first.

![Afi demo: say "Hey Afi", it works quietly in the corner, shows details only when asked, and asks before anything risky](docs/media/afi-demo.gif)

[Watch the demo as a video (MP4, 37 s)](docs/media/afi-demo.mp4)

| Works quietly in the corner | Full answer when you ask | Asks before anything risky |
| --- | --- | --- |
| ![The floating Helper in the corner of the screen while Afi works](docs/media/orb-working.png) | ![Afi's panel with the full answer and the steps it took](docs/media/panel.png) | ![An Allow / Deny card before Afi runs git push](docs/media/confirm.png) |

Drag the floating Helper anywhere on any screen and it stays there, even after a restart. A plain click still opens the panel. To put it back in the corner, use the menu-bar (or tray) icon's **Move Helper back to the corner**.

On Windows, the first-run setup looks like this:

![Afi's first-run screen on Windows](docs/media/windows-setup.png)

See [ARCHITECTURE.md](ARCHITECTURE.md) for how it is built.

## Install (no terminal needed)

1. Double-click **`Afi-Installer.dmg`** in this folder.
2. Drag **Afi** onto **Applications**, then open Afi from Applications (or Launchpad).
3. The first time, Afi shows a setup screen with two choices:
   - **Use my Claude subscription** (recommended). Afi works through the Claude Code app on your Mac and uses the Claude account it's signed in with, so there's nothing to paste. If Claude Code isn't installed or signed in, the button tells you what to do. This is meant for your own personal use on your own Mac.
   - **Use a Claude API key.** Click **Get my API key**, create a key in the Claude Console, paste it in and click **Connect**.

Afi now lives in the menu bar as **✦ Afi** and starts when you log in. Press **⌥ Space** any time to talk to it, and **Esc** to stop a task or hide it.

![Afi setup screen](docs/setup-screen.png)

**Hands-free:** just say **"Hey Afi"**. Afi pops up, says "Hey Akash, how can I help?" (it uses the name in ⚙ Settings), listens for your request, does it and says the answer out loud. You can also say it in one breath: "Hey Afi, open Safari". Listening runs on-device with Apple's speech recognition; turn it off in ⚙ with **Listen for "Hey Afi"**.

**Follow-ups and background talk:** right after Afi answers (about 12 seconds), just keep talking, no "Hey Afi" needed. After that, start with "Afi …" so Afi knows you mean it and not someone else in the room or on a call. Lone stray words are ignored. Anything you say or type while Afi is still working goes straight into that task, so "also open Facebook" or "show me before you submit" changes what it is doing now instead of waiting until it finishes.

**The orb:** Afi lives in a small floating circle in the corner of your screen. It pulses while listening, spins while working, ripples while speaking and turns amber when it needs your OK. Click it, or say "show me", to open the panel with the full answer and every step; "hide" closes it. Afi keeps listening while it works: say "stop" to cancel, or say your next request and it runs as soon as the current one is done.

**Push to talk:** click 🎙, speak, then click ■. Afi uses the Mac's built-in speech recognition, so there's nothing to install; macOS asks once for Microphone and Speech Recognition access.

**If you copy the installer to another Mac**, macOS may say Afi "can't be opened" because it isn't signed with an Apple developer certificate. Right-click Afi in Applications, choose **Open**, then **Open** again. You only need to do this once.

## Build from source (developers)

```bash
npm install
```

```bash
npm start
```

```bash
npm run dist
```

`npm start` runs Afi straight from the source. `npm run dist` builds the installer into `release/`. When running from source, Afi also picks up `ANTHROPIC_API_KEY` or an `ant auth login` sign-in, and voice uses whisper.cpp (`brew install whisper-cpp` plus a model in `~/.afi/models`) because Apple's recognizer only works inside the packaged app.

## macOS permissions

The first time Afi does certain things, macOS asks for permission (for **Afi**, or **Electron** when running from source). Allow them, or turn them on later in System Settings › Privacy & Security:

- **Microphone** and **Speech Recognition**, for voice input.
- **Screen Recording**, for the `screenshot` tool. Without it, macOS quietly returns a picture of just the wallpaper, so if Afi says it sees an empty desktop, grant this and restart Afi.
- **Automation**, when it controls Terminal, Safari, Chrome and so on via AppleScript.
- **Accessibility**, if you ask it to type or click through System Events.

## Memory, your screen, routines and selected text

- **Memory:** say "remember that my shop project is in ~/workspace/shop" and Afi knows it in every later conversation. Afi also notes lasting facts on its own. See and edit everything it remembers in ⚙ Settings > *What Afi remembers about you*; say "forget …" to remove a note.
- **Your screen:** Afi notes which app you were in when you called it. "What's this error?" or "what am I looking at?" makes it take a screenshot and look (Afi's own windows are left out).
- **Selected text:** select text in any app, then say or type "fix the grammar in this", "translate this to Bangla" or "summarize what I selected". Afi copies the selection (your clipboard is put back afterwards) and, when you asked for a change, pastes the new text over it. On a Mac this needs Accessibility access for Afi.
- **Routines:** "every weekday at 9, check my GitHub pull requests and tell me what needs me". Afi asks once to set it up, then runs it at that time, shows a notification and says the first sentence. A run missed while the computer slept happens when it wakes, up to 3 hours late. Pause, run now or delete routines in ⚙ Settings.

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

Click ⚙ in Afi. Stored in `~/Library/Application Support/Afi/settings.json`: model (default `claude-opus-5-5`), effort (default `medium`; raise it for harder tasks), hotkey, default folder, speak replies, open at login, change API key, and "run risky actions without asking" (off by default; leave it off).


## Windows

Afi also runs on Windows 10 (1809 or later) and Windows 11.

- **Install:** download `Afi-Setup-<version>.exe` (from the GitHub Actions "Windows build" run, artifact *Afi-Setup-Windows*) and run it. It installs for your user only and needs no admin rights. Windows SmartScreen may warn because the installer isn't code-signed: choose *More info*, then *Run anyway*.
- **Claude:** install [Claude Code](https://claude.com/claude-code) and sign in once, or paste an API key in setup.
- **Shortcut:** Ctrl+Alt+Space opens Afi (change it in Settings). The Helper sits in the corner of the screen and in the system tray.
- **Voice:** "Hey Afi" uses Windows' speech recognizer. Turn on *Settings > Privacy & security > Speech > Online speech recognition* for good accuracy; without it Afi falls back to the offline recognizer. Microphone access for desktop apps must be on too. Afi's setup screen opens both pages for you.
- **What Afi uses:** PowerShell for commands and app control, the Start menu to open apps, and System.Speech voices (add more under *Settings > Time & language > Speech*).

Build it yourself on Windows (Node 22 and the .NET 8 SDK):

```
npm ci
npm run dist:win
```

The voice helper (`native/win/AfiListen`) can also be cross-built on a Mac with `npm run build:helper:win`.

## Demo video

The demo GIF, video and screenshots in `docs/media/` are recorded from Afi's real interface, driven by a scripted conversation (no Claude calls): `npm run demo` (needs `ffmpeg`).
