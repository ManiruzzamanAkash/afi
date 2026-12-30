// Records Afi's demo video and README screenshots.
// The panel and the floating Helper are Afi's real interface (dist/renderer), driven by a
// scripted series of the same events the main process sends. Nothing here talks to Claude.
//
//   npm run build && npx electron scripts/demo/record.js
//
// Output: docs/media/afi-demo.mp4, docs/media/afi-demo.gif and screenshots in docs/media/.
const { app, BrowserWindow } = require("electron");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.join(__dirname, "../..");
const OUT = path.join(ROOT, "docs/media");
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), "afi-demo-"));
const FPS = 25;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function view(width, height, query) {
  const w = new BrowserWindow({
    width, height, show: false, frame: false, transparent: true,
    webPreferences: { offscreen: true, preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: false },
  });
  w.webContents.setFrameRate(FPS);
  w.loadFile(path.join(ROOT, "dist/renderer/index.html"), query ? { query } : undefined);
  return w;
}

// ---- the story ----
let panel, orb;
const state = { caption: "", who: "", panelAlpha: 0, panelTarget: 0 };
const send = (e) => { panel.webContents.send("afi:event", e); orb.webContents.send("afi:event", e); };
const say = (who, text) => { state.who = who; state.caption = text; };
async function typeCaption(who, text, ms = 1600, voiceHeard = false) {
  const words = text.split(" ");
  for (let i = 1; i <= words.length; i++) {
    const part = words.slice(0, i).join(" ");
    say(who, `“${part}”`);
    if (voiceHeard) send({ type: "voice", state: "heard", text: part });
    await sleep(ms / words.length);
  }
}
async function stream(text, ms = 1200) {
  const chunks = text.match(/.{1,12}/gs);
  for (const c of chunks) { send({ type: "text", delta: c }); await sleep(ms / chunks.length); }
}
const marks = {};
let frameNo = 0;
const mark = (name) => (marks[name] = frameNo);

async function story() {
  say("", "Afi lives in the corner of your screen.");
  await sleep(2400);
  say("", "Just say “Hey Afi”, then what you want done.");
  await sleep(1800);
  send({ type: "voice", state: "listening" });
  await typeCaption("You:", "Hey Afi, open my afi project in VS Code and tell me what changed today", 3200);
  await sleep(500);
  send({ type: "voice", state: "idle" });
  send({ type: "user", text: "open my afi project in VS Code and tell me what changed today" });
  send({ type: "voice", state: "speaking" });
  say("Afi:", "“Got it.”");
  await sleep(900);
  send({ type: "voice", state: "listening" });
  say("", "It keeps listening while it works. No window in your way.");
  mark("orb-working");
  send({ type: "tool_start", id: "t1", name: "Bash", summary: "$ code ~/workspace/afi" });
  await sleep(1100);
  send({ type: "tool_end", id: "t1", ok: true, output: "" });
  send({ type: "tool_start", id: "t2", name: "Bash", summary: "$ git log --since=midnight --oneline" });
  await sleep(1500);
  send({ type: "tool_end", id: "t2", ok: true, output: "04f2d6d Commit as ManiruzzamanAkash only\n77bab1a Windows helper fixes\nfb4e1ed Windows support\nbc40122 Helper logo" });
  await stream("You made **4 commits** today, mostly Windows support.\n\n- **Windows support:** PowerShell tools, a Windows voice helper and an installer\n- **Helper logo** for the app, tray and floating orb\n- Commits now go out as ManiruzzamanAkash only\n\nVS Code is open on `~/workspace/afi`.", 1400);
  send({ type: "turn_end" });
  send({ type: "done" });
  send({ type: "voice", state: "speaking" });
  say("Afi:", "“You made 4 commits today, mostly Windows support.”");
  await sleep(3000);
  send({ type: "voice", state: "listening" });
  say("", "It only says the short version. Want the details?");
  await sleep(1800);
  await typeCaption("You:", "Show me.", 600);
  await sleep(300);
  state.panelTarget = 1;
  say("", "The full answer and every step, only when you ask.");
  await sleep(2600);
  mark("panel");
  await sleep(1000);
  say("", "Anything risky waits for your OK, by voice or a click.");
  await sleep(1600);
  await typeCaption("You:", "Push it to GitHub", 1200, true);
  await sleep(400);
  send({ type: "voice", state: "listening" });
  send({ type: "user", text: "Push it to GitHub" });
  send({ type: "tool_start", id: "t3", name: "Bash", summary: "$ git push" });
  await sleep(700);
  send({ type: "confirm", id: "t3", name: "Bash", summary: "$ git push", detail: '{\n  "command": "git push"\n}', always: undefined });
  send({ type: "voice", state: "speaking" });
  say("Afi:", "“Can I push to GitHub?”");
  await sleep(2200);
  mark("confirm");
  send({ type: "voice", state: "listening" });
  await typeCaption("You:", "Yes", 500, true);
  await sleep(300);
  send({ type: "confirm_answered", id: "t3" });
  await sleep(900);
  send({ type: "tool_end", id: "t3", ok: true, output: "To github.com:ManiruzzamanAkash/afi.git\n   77bab1a..04f2d6d  main -> main" });
  await stream("Pushed **4 commits** to GitHub.", 500);
  send({ type: "turn_end" });
  send({ type: "done" });
  send({ type: "voice", state: "speaking" });
  say("Afi:", "“Pushed to GitHub.”");
  await sleep(1800);
  mark("done");
  send({ type: "voice", state: "idle" });
  await typeCaption("You:", "Thanks, bye", 700);
  state.panelTarget = 0;
  await sleep(1200);
  say("", "Afi: your Mac or Windows PC, by voice. Powered by Claude.");
  await sleep(2800);
}

// ---- capture ----
async function record() {
  const frames = [];
  let running = true;
  const loop = (async () => {
    const t0 = Date.now();
    while (running) {
      const target = t0 + frameNo * (1000 / FPS);
      if (Date.now() < target) await sleep(target - Date.now());
      state.panelAlpha += Math.sign(state.panelTarget - state.panelAlpha) * Math.min(Math.abs(state.panelTarget - state.panelAlpha), 0.12);
      const [p, o] = await Promise.all([panel.webContents.capturePage(), orb.webContents.capturePage()]);
      const n = String(frameNo).padStart(5, "0");
      fs.writeFileSync(path.join(WORK, `p${n}.png`), p.toPNG());
      fs.writeFileSync(path.join(WORK, `o${n}.png`), o.toPNG());
      frames.push({ caption: state.caption, who: state.who, panelAlpha: Math.round(state.panelAlpha * 100) / 100 });
      frameNo++;
    }
  })();
  await story();
  running = false;
  await loop;
  return frames;
}

async function compose(frames) {
  const stage = new BrowserWindow({ width: 1280, height: 800, show: false, webPreferences: { offscreen: true } });
  await stage.loadFile(path.join(__dirname, "stage.html"));
  await stage.webContents.executeJavaScript(`document.getElementById("tray").src = ${JSON.stringify("file://" + path.join(ROOT, "assets/trayTemplate@2x.png"))}`);
  fs.mkdirSync(path.join(WORK, "out"), { recursive: true });
  for (let i = 0; i < frames.length; i++) {
    const n = String(i).padStart(5, "0");
    const f = { ...frames[i], panel: "file://" + path.join(WORK, `p${n}.png`), orb: "file://" + path.join(WORK, `o${n}.png`) };
    await stage.webContents.executeJavaScript(`setFrame(${JSON.stringify(f)})`);
    const img = await stage.webContents.capturePage();
    fs.writeFileSync(path.join(WORK, "out", `f${n}.png`), img.toPNG());
  }
}

app.whenReady().then(async () => {
  app.dock?.hide();
  try {
    panel = view(680, 520);
    orb = view(76, 76, { view: "orb" });
    await Promise.all([panel, orb].map((w) => new Promise((r) => w.webContents.once("did-finish-load", r))));
    await sleep(1500);
    const frames = await record();
    console.log(`recorded ${frames.length} frames`);
    await compose(frames);
    const seq = path.join(WORK, "out", "f%05d.png");
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-framerate", String(FPS), "-i", seq, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20", "-movflags", "+faststart", path.join(OUT, "afi-demo.mp4")]);
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-framerate", String(FPS), "-i", seq, "-vf",
      "fps=12,scale=800:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4", path.join(OUT, "afi-demo.gif")]);
    for (const [name, i] of Object.entries(marks)) fs.copyFileSync(path.join(WORK, "out", `f${String(i).padStart(5, "0")}.png`), path.join(OUT, `${name}.png`));
    console.log(`done: ${OUT}`);
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  }
  app.quit();
});
app.on("window-all-closed", () => undefined);
