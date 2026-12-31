// Memory, routines and the permission rules for Afi's own tools. No network.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Memory } = require("../dist/main/memory");
const { Routines, lastOccurrence, describeSchedule } = require("../dist/main/routines");
const { afiToolName, isHarmless, isRisky } = require("../dist/main/permissions");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "afi-features-"));

// Memory
const m = new Memory(dir);
assert.match(m.prompt(), /don't remember anything/);
assert.match(m.add("The shop project is in ~/workspace/shop"), /Remembered/);
assert.equal(m.add("the shop project is in ~/workspace/shop"), "Already remembered.");
m.add("Prefers short answers");
assert.deepEqual(m.notes(), ["The shop project is in ~/workspace/shop", "Prefers short answers"]);
assert.match(m.prompt(), /- Prefers short answers/);
assert.match(m.forget("SHOP"), /Forgot 1/);
assert.deepEqual(new Memory(dir).notes(), ["Prefers short answers"]);
assert.match(m.forget("nothing like this"), /Nothing remembered/);
console.log("memory ok");

// Routines
const weekdays = ["mon", "tue", "wed", "thu", "fri"];
const wed0910 = new Date(2026, 11, 30, 9, 10); // Wednesday 30 Dec 2026, 09:10
assert.equal(lastOccurrence({ time: "09:00", days: weekdays }, wed0910).getTime(), new Date(2026, 11, 30, 9, 0).getTime());
assert.equal(lastOccurrence({ time: "09:30", days: weekdays }, wed0910).getTime(), new Date(2026, 11, 29, 9, 30).getTime());
assert.equal(lastOccurrence({ time: "08:00", days: ["sat"] }, wed0910).getTime(), new Date(2026, 11, 26, 8, 0).getTime());
assert.equal(describeSchedule({ time: "09:00", days: weekdays }), "Weekdays at 09:00");
assert.equal(describeSchedule({ time: "7:15", days: ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] }), "Every day at 7:15");

const rs = new Routines(dir);
const r = rs.add({ name: "Morning PRs", prompt: "Check my PRs", time: "09:00", days: weekdays, speak: true });
rs.update(r.id, { createdAt: new Date(2026, 11, 29, 12, 0).getTime() });
assert.deepEqual(rs.due(new Date(2026, 11, 30, 8, 59)).map((x) => x.id), [], "not yet");
assert.deepEqual(rs.due(new Date(2026, 11, 30, 9, 0)).map((x) => x.id), [r.id], "due at 9");
assert.deepEqual(rs.due(new Date(2026, 11, 30, 13, 0)).map((x) => x.id), [], "too late to catch up after 3 hours");
rs.update(r.id, { lastRun: new Date(2026, 11, 30, 9, 0, 5).getTime() });
assert.deepEqual(rs.due(new Date(2026, 11, 30, 9, 30)).map((x) => x.id), [], "ran already");
rs.update(r.id, { enabled: false });
assert.deepEqual(rs.due(new Date(2026, 11, 31, 9, 1)).map((x) => x.id), [], "paused");
assert.equal(new Routines(dir).find("morning").id, r.id, "saved and found by name");
assert.ok(rs.remove(r.id));
assert.equal(new Routines(dir).all().length, 0);
console.log("routines ok");

// Permissions for Afi's tools (Claude Code sees them as mcp__afi__<name>)
assert.equal(afiToolName("mcp__afi__remember"), "remember");
for (const t of ["remember", "forget", "selected_text", "screenshot", "list_routines", "remove_routine"]) {
  assert.ok(isHarmless({ tool: t, input: {} }), t);
}
assert.ok(!isHarmless({ tool: "add_routine", input: {} }) && isRisky({ tool: "add_routine", input: {} }), "adding a routine always asks");
assert.ok(!isHarmless({ tool: "replace_selection", input: { text: "x" } }) && !isRisky({ tool: "replace_selection", input: { text: "x" } }));
console.log("afi tool permissions ok");
