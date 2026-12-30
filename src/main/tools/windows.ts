import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { which } from "../bin";
import { powershell } from "../platform";
import { defineTool } from "./types";
import { exec, formatResult } from "./exec";
import { expandHome } from "./shell";

// The Windows versions of Afi's app tools. Same names as the Mac ones in mac.ts,
// so prompts and permissions work the same. Values reach PowerShell as JSON on
// stdin ($in), never spliced into the script.

export const openAppTool = defineTool({
  name: "open_app",
  description:
    "Launch a Windows application by name (as in the Start menu, e.g. \"Notepad\", \"Microsoft Edge\", \"Spotify\"), " +
    "or bring it to the front if it is already running.",
  schema: z.object({ app: z.string().min(1).describe('App name, e.g. "Notepad", "Slack", "Excel"') }),
  risk: () => "safe",
  summarize: (i) => `Open ${i.app}`,
  async run(i, ctx) {
    const script = `
$name = [string]$in.app
$running = Get-Process | ?{ $_.MainWindowHandle -ne 0 -and ($_.MainWindowTitle -like "*$name*" -or $_.ProcessName -like "*$($name -replace ' ','')*") } | Select-Object -First 1
if ($running) {
  Add-Type -Namespace Afi -Name Win -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);'
  [Afi.Win]::ShowWindow($running.MainWindowHandle, 9) | Out-Null
  [Afi.Win]::SetForegroundWindow($running.MainWindowHandle) | Out-Null
  "Brought $($running.ProcessName) to the front"; exit 0
}
$app = Get-StartApps | ?{ $_.Name -eq $name } | Select-Object -First 1
if (-not $app) { $app = Get-StartApps | ?{ $_.Name -like "*$name*" } | Select-Object -First 1 }
if ($app) { Start-Process "shell:AppsFolder\\$($app.AppID)"; "Opened $($app.Name)"; exit 0 }
Start-Process $name; "Started $name"`;
    return formatResult(await powershell(script, { app: i.app }, { signal: ctx.signal }));
  },
});

const OPEN_IN_BROWSER = `
$b = ([string]$in.browser).ToLower() -replace 'google ','' -replace 'microsoft ','ms' -replace ' browser',''
if ($b -eq 'edge') { $b = 'msedge' }
if ($b) { Start-Process $b -ArgumentList $in.url } else { Start-Process $in.url }`;

export const openUrlTool = defineTool({
  name: "open_url",
  description: "Open a web page in the default browser, or in a named browser (\"chrome\", \"msedge\", \"firefox\", \"brave\").",
  schema: z.object({
    url: z.string().url().refine((u) => /^https?:\/\//i.test(u), "Only http(s) URLs"),
    browser: z.string().optional().describe('Optional browser, e.g. "chrome", "msedge", "firefox"'),
  }),
  risk: () => "safe",
  summarize: (i) => `Open ${i.url}${i.browser ? ` in ${i.browser}` : ""}`,
  async run(i, ctx) {
    return formatResult(await powershell(OPEN_IN_BROWSER, { url: i.url, browser: i.browser ?? "" }, { signal: ctx.signal }));
  },
});



export const vscodeTool = defineTool({
  name: "vscode_open",
  description: "Open a file or folder in Visual Studio Code, optionally at a line.",
  schema: z.object({
    path: z.string().min(1),
    line: z.number().int().positive().optional(),
    new_window: z.boolean().optional(),
  }),
  risk: () => "safe",
  summarize: (i) => `Open ${i.path}${i.line ? `:${i.line}` : ""} in VS Code`,
  async run(i, ctx) {
    const code = which("code");
    if (!code) return "VS Code's `code` command wasn't found. Install VS Code from https://code.visualstudio.com";
    const target = expandHome(i.path);
    const args = [...(i.new_window ? ["-n"] : []), ...(i.line ? ["-g", `${target}:${i.line}`] : [target])];
    return formatResult(await exec(code, args, { signal: ctx.signal }));
  },
});

export const claudeCodeTool = defineTool({
  name: "claude_code",
  description:
    "Hand a coding task to Claude Code in a project folder. mode 'headless' runs `claude -p` and returns " +
    "its final answer (use allow_edits to let it change files). mode 'terminal' opens an interactive " +
    "Claude Code session in a terminal window for the user to watch and steer.",
  schema: z.object({
    prompt: z.string().min(1).describe("The task, written as you would brief a developer"),
    cwd: z.string().min(1).describe("Project folder"),
    mode: z.enum(["headless", "terminal"]).default("headless"),
    allow_edits: z.boolean().default(false),
  }),
  risk: () => "confirm",
  summarize: (i) =>
    `Claude Code (${i.mode}${i.allow_edits ? ", may edit files" : ", read-only"}) in ${i.cwd}: ${i.prompt}`,
  async run(i, ctx) {
    const claude = which("claude");
    if (!claude) return "Claude Code CLI not found. Install it from https://claude.com/claude-code";
    const cwd = expandHome(i.cwd);
    if (i.mode === "terminal") {
      // Windows Terminal if present, else a classic PowerShell window.
      const script = `
$cmd = "& '" + ($in.claude -replace "'","''") + "' '" + ($in.prompt -replace "'","''") + "'"
$args2 = @('-NoExit','-EncodedCommand',[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($cmd)))
if (Get-Command wt.exe -ErrorAction SilentlyContinue) { Start-Process wt.exe -ArgumentList (@('-d', $in.cwd, 'powershell') + $args2) }
else { Start-Process powershell -WorkingDirectory $in.cwd -ArgumentList $args2 }
"Opened Claude Code in a terminal"`;
      return formatResult(await powershell(script, { claude, prompt: i.prompt, cwd }, { signal: ctx.signal }));
    }
    const args = ["-p", i.prompt, "--output-format", "text"];
    if (i.allow_edits) args.push("--permission-mode", "acceptEdits");
    return formatResult(await exec(claude, args, { cwd, timeoutMs: 30 * 60_000, signal: ctx.signal }));
  },
});

export const screenshotTool = defineTool({
  name: "screenshot",
  description: "Capture the main screen and look at it. Use it to see what the user sees before acting in an app.",
  schema: z.object({}),
  risk: () => "safe",
  summarize: () => "Take a screenshot",
  async run(_i, ctx) {
    const file = path.join(os.tmpdir(), `afi-shot-${Date.now()}.jpg`);
    // Capture the primary screen, scaled so the long side is at most 1568px.
    const script = `
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -Namespace Afi -Name Dpi -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();'
[Afi.Dpi]::SetProcessDPIAware() | Out-Null
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$full = New-Object System.Drawing.Bitmap $b.Width, $b.Height
$g = [System.Drawing.Graphics]::FromImage($full); $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
$scale = [Math]::Min(1, 1568 / [Math]::Max($b.Width, $b.Height))
$out = New-Object System.Drawing.Bitmap ([int]($b.Width*$scale)), ([int]($b.Height*$scale))
$g2 = [System.Drawing.Graphics]::FromImage($out); $g2.InterpolationMode = 'HighQualityBicubic'; $g2.DrawImage($full, 0, 0, $out.Width, $out.Height)
$out.Save($in.file, [System.Drawing.Imaging.ImageFormat]::Jpeg)`;
    const shot = await powershell(script, { file }, { signal: ctx.signal });
    if (shot.code !== 0 || !fs.existsSync(file)) return `Screenshot failed.\n${formatResult(shot)}`;
    const data = fs.readFileSync(file).toString("base64");
    fs.unlinkSync(file);
    return [
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data } },
      { type: "text", text: "Screenshot of the main display." },
    ];
  },
});

export const powershellTool = defineTool({
  name: "powershell_script",
  description:
    "Run a multi-line PowerShell script to control Windows and apps: window management, the clipboard, " +
    "COM automation (Excel, Word, Outlook), UI Automation, system info. Always asks the user first. " +
    "For a single command, run_shell is simpler.",
  schema: z.object({ script: z.string().min(1) }),
  risk: () => "confirm",
  summarize: (i) => `PowerShell: ${i.script.split("\n")[0].slice(0, 120)}`,
  async run(i, ctx) {
    return formatResult(await powershell(i.script, null, { signal: ctx.signal, timeoutMs: 120_000 }));
  },
});

export const speakTool = defineTool({
  name: "speak",
  description: "Say a short sentence out loud with the computer's voice.",
  schema: z.object({ text: z.string().min(1).max(1000) }),
  risk: () => "safe",
  summarize: (i) => `Say "${i.text.slice(0, 80)}"`,
  async run(i, ctx) {
    const script = "Add-Type -AssemblyName System.Speech;$s=New-Object System.Speech.Synthesis.SpeechSynthesizer;if($in.voice){try{$s.SelectVoice($in.voice)}catch{}};$s.Speak($in.text)";
    return formatResult(await powershell(script, { voice: ctx.settings.voice, text: i.text }, { signal: ctx.signal }));
  },
});
