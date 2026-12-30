// Windows-only checks, run in CI on a real Windows machine after `npm run build:main`:
// PowerShell plumbing, voices, screenshots, app launching, and the voice helper.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const path = require("node:path");
const readline = require("node:readline");

if (process.platform !== "win32") {
  console.log("win-check: skipped (not Windows)");
  process.exit(0);
}

const platform = require("../dist/main/platform");
const win = require("../dist/main/tools/windows");
const { which } = require("../dist/main/bin");
const ctx = { signal: new AbortController().signal, settings: { voice: "", defaultCwd: process.cwd() } };

async function step(name, fn) {
  const t = Date.now();
  try {
    await fn();
    console.log(`ok   ${name} (${Date.now() - t} ms)`);
  } catch (err) {
    console.error(`FAIL ${name}: ${err && err.stack ? err.stack : err}`);
    process.exitCode = 1;
  }
}

function helperLines(args, onLine, ms) {
  return new Promise((resolve, reject) => {
    const exe = process.env.AFI_LISTEN || path.join(__dirname, "../build/win/afi-listen.exe");
    const child = spawn(exe, args, { windowsHide: true });
    const lines = [];
    const timer = setTimeout(() => {
      child.kill();
      resolve(lines);
    }, ms);
    readline.createInterface({ input: child.stdout }).on("line", (l) => {
      lines.push(l);
      if (onLine(l, child)) {
        clearTimeout(timer);
        child.kill();
        resolve(lines);
      }
    });
    child.stderr.on("data", (d) => process.stderr.write(`[helper] ${d}`));
    child.on("error", reject);
    child.on("exit", () => {
      clearTimeout(timer);
      resolve(lines);
    });
  });
}

(async () => {
  await step("PowerShell gets JSON input intact", async () => {
    const tricky = `it's "quoted" & $(not run) ; done`;
    const r = await platform.powershell("Write-Output $in.text", { text: tricky });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout.trim(), tricky);
  });

  await step("English voices are listed", async () => {
    const voices = await platform.englishVoices();
    console.log(`     voices: ${voices.join(", ")}`);
    assert.ok(voices.length > 0);
  });

  await step("first name is read", async () => {
    console.log(`     name: ${JSON.stringify(platform.firstName())}`);
  });

  await step("screenshot returns an image", async () => {
    const out = await win.screenshotTool.run({}, ctx);
    assert.ok(Array.isArray(out), String(out));
    assert.equal(out[0].type, "image");
    assert.ok(out[0].source.data.length > 1000);
  });

  await step("open_app starts Notepad, then it is closed", async () => {
    const r = await win.openAppTool.run({ app: "Notepad" }, ctx);
    console.log(`     ${r.replace(/\n/g, " | ")}`);
    assert.match(r, /exit code: 0/);
    await new Promise((res) => setTimeout(res, 3000));
    const ps = await platform.powershell("@(Get-Process notepad -ErrorAction SilentlyContinue).Count");
    assert.ok(Number(ps.stdout.trim()) >= 1, `notepad not running: ${ps.stdout} ${ps.stderr}`);
    await platform.powershell("Stop-Process -Name notepad -ErrorAction SilentlyContinue");
  });

  await step("shell tool runs PowerShell", async () => {
    const { shellTool } = require("../dist/main/tools/shell");
    const r = await shellTool.run({ command: "Get-Date -Format yyyy; Write-Output afi-ok" }, ctx);
    assert.match(r, /afi-ok/);
  });

  await step("which() finds node and powershell", async () => {
    assert.ok(which("node"), "node");
    assert.ok(which("powershell"), "powershell");
  });

  await step("speech helper lists voices", async () => {
    const lines = await helperLines(["--voices"], () => false, 20_000);
    console.log(`     ${lines.join(" | ")}`);
    assert.ok(lines.length > 0);
  });

  await step("speech helper speaks", async () => {
    const exe = process.env.AFI_LISTEN || path.join(__dirname, "../build/win/afi-listen.exe");
    const { exec } = require("../dist/main/tools/exec");
    const r = await exec(exe, ["--say", "Hello from Afi."], { timeoutMs: 30_000 });
    assert.equal(r.code, 0, r.stderr);
  });

  await step("speech helper starts listening (or reports why not) and speaks", async () => {
    let ready = false;
    const lines = await helperLines(
      ["en-US"],
      (l, child) => {
        const m = JSON.parse(l);
        if (m.t === "ready") {
          ready = true;
          child.stdin.write(`speak ${JSON.stringify({ voice: "", text: "Afi test." })}\n`);
        }
        if (m.t === "error") return true; // no microphone on a CI machine is fine, as long as it says so
        return m.t === "spoken";
      },
      30_000,
    );
    console.log(`     ${lines.join(" | ")}`);
    assert.ok(lines.length > 0, "helper printed nothing");
    for (const l of lines) JSON.parse(l); // every line is JSON
    if (ready) assert.ok(lines.some((l) => JSON.parse(l).t === "spoken"), "spoke nothing");
  });

  console.log(process.exitCode ? "win-check FAILED" : "win-check ok");
})();
