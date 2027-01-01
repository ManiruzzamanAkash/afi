// Drives the agent loop with a scripted fake model: no network, no cost.
// Checks one safe tool, one confirm-gated tool (denied, then allowed), and the shell classifier.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Agent } = require("../dist/main/agent");
const { TOOLS, ToolRegistry } = require("../dist/main/tools");
const { classifyShell } = require("../dist/main/tools/shell");

for (const [cmd, want] of [
  ["ls -la ~/Downloads", "safe"],
  ["git status", "safe"],
  ["cat a.txt | grep foo", "safe"],
  ["rm -rf ~/x", "confirm"],
  ["echo hi > f.txt", "confirm"],
  ["find . -delete", "confirm"],
  ["git push", "confirm"],
  ["npm install", "confirm"],
  ["ls; rm x", "confirm"],
  ["env rm ~/x", "confirm"],
  ['env sh -c "rm x"', "confirm"],
  ["git branch -D main", "confirm"],
  ["git branch -a", "safe"],
  ["git remote remove origin", "confirm"],
  ["git diff --output=f", "confirm"],
  ["sort -o f a.txt", "confirm"],
  ["uniq in out", "confirm"],
  ["tree -o f", "confirm"],
  ["find . -fprint f", "confirm"],
  ["rg --pre sh x", "confirm"],
  ["cat =(rm x)", "confirm"],
  ["ls *(e:'rm x':)", "confirm"],
  ["echo $HOME", "confirm"],
]) assert.equal(classifyShell(cmd), want, cmd);

const target = path.join(os.tmpdir(), `afi-smoke-${process.pid}.txt`);
const settings = {
  model: "fake", effort: "low", hotkey: "Alt+Space", speakReplies: false,
  autoApprove: false, defaultCwd: os.tmpdir(), whisperModel: "",
};

function scriptedModel() {
  const requests = [];
  let turn = 0;
  return {
    requests,
    async run(params, onText) {
      requests.push(JSON.parse(JSON.stringify(params)));
      turn++;
      const msg = (content, stop_reason) => ({ id: `m${turn}`, type: "message", role: "assistant", model: "fake", content, stop_reason, usage: {} });
      if (turn % 2 === 1) {
        return msg([
          { type: "text", text: "On it." },
          { type: "tool_use", id: `t${turn}a`, name: "run_shell", input: { command: "pwd" } },
          { type: "tool_use", id: `t${turn}b`, name: "write_file", input: { path: target, contents: "hello" } },
        ], "tool_use");
      }
      onText("Done.");
      return msg([{ type: "text", text: "Done." }], "end_turn");
    },
  };
}

(async () => {
  const registry = new ToolRegistry(TOOLS);
  const defs = registry.definitions();
  assert.ok(defs.every((d) => d.input_schema.type === "object" && !("$schema" in d.input_schema)));

  for (const allow of [false, true]) {
    const model = scriptedModel();
    const agent = new Agent(model, registry, () => settings);
    const events = [];
    const asked = [];
    await agent.send("test", (e) => events.push(e), async (req) => { asked.push(req.name); return allow; });

    assert.deepEqual(asked, ["write_file"], "only the risky tool asks");
    const results = model.requests[1].messages[2].content;
    assert.equal(results.length, 2, "both tool results in one user message");
    assert.match(results[0].content, /exit code: 0/);
    assert.equal(!!results[1].is_error, !allow);
    assert.equal(fs.existsSync(target), allow);
    assert.ok(events.some((e) => e.type === "done"));
    assert.ok(model.requests[0].fallbacks === "default" && model.requests[0].output_config.effort === "low");
    console.log(`agent loop ok (confirm ${allow ? "allowed" : "denied"})`);
  }
  fs.unlinkSync(target);

  // Something the user adds while the task runs reaches Claude at its next step,
  // and a message added after the last step gets its own turn.
  {
    const requests = [];
    let turn = 0;
    let agent;
    const model = {
      async run(params, onText) {
        requests.push(JSON.parse(JSON.stringify(params)));
        turn++;
        const msg = (content, stop_reason) => ({ id: `m${turn}`, type: "message", role: "assistant", model: "fake", content, stop_reason, usage: {} });
        if (turn === 1) {
          agent.inject("also open Facebook");
          return msg([{ type: "tool_use", id: "i1", name: "run_shell", input: { command: "pwd" } }], "tool_use");
        }
        if (turn === 2) agent.inject("and show me before you submit");
        onText("ok");
        return msg([{ type: "text", text: "ok" }], "end_turn");
      },
    };
    agent = new Agent(model, registry, () => settings);
    assert.equal(agent.inject("nothing runs"), false);
    await agent.send("submit the standup", () => {}, async () => true);
    assert.equal(requests.length, 3);
    const flat = (m) => JSON.stringify(m.content);
    assert.match(flat(requests[1].messages.at(-1)), /tool_result.*also open Facebook/);
    assert.match(flat(requests[2].messages.at(-1)), /show me before you submit/);
    assert.equal(agent.inject("late"), false, "nothing runs after the task");
    console.log("agent takes messages mid-task ok");
  }
  console.log(`tools: ${defs.map((d) => d.name).join(", ")}`);
})().catch((e) => { console.error(e); process.exit(1); });
