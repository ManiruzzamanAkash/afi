// Live check of the Claude Code engine (uses the signed-in Claude Code; small real usage).
// 1) a plain reply, 2) a file write that must hit the Allow/Deny path and be denied.
const os = require("node:os");
const fs = require("node:fs");
const path = require("node:path");
const { ClaudeCodeEngine, claudeCodeStatus } = require("../dist/main/claudeCodeEngine");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "afi-cc-"));
const settings = { engine: "claude-code", effort: "low", autoApprove: false, defaultCwd: dir };
(async () => {
  console.log("status:", await claudeCodeStatus());
  const eng = new ClaudeCodeEngine(() => settings);
  const log = (e) => e.type !== "text" && console.log(" event:", JSON.stringify(e).slice(0, 200));
  let text = "";
  const asked = [];
  const confirm = async (req) => { asked.push(req.summary); return false; };
  await eng.send("Reply with exactly the word: ready", (e) => { if (e.type === "text") text += e.delta; log(e); }, confirm);
  console.log("reply1:", JSON.stringify(text.trim()));
  text = "";
  await eng.send(`Create a file named hello.txt in ${dir} containing hi. Use the Write tool.`, (e) => { if (e.type === "text") text += e.delta; log(e); }, confirm);
  console.log("asked:", asked);
  console.log("file exists:", fs.existsSync(path.join(dir, "hello.txt")));
  console.log("reply2:", JSON.stringify(text.trim().slice(0, 200)));
})().catch((e) => { console.error("FAIL", e); process.exit(1); });
