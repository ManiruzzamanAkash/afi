// Which actions run without a card, and what "Always allow" remembers.
const assert = require("node:assert/strict");
const { isHarmless, isRisky, ruleFor } = require("../dist/main/permissions");
const bash = (command) => ({ tool: "Bash", input: { command } });

// Harmless: no card.
for (const c of [
  `osascript -e 'tell application "Notes" to quit'`,
  `osascript -e 'tell application "Safari" to activate'`,
  "open -a Notes", "open https://example.com", "df -h", "ls ~/Desktop", "date",
]) assert.ok(isHarmless(bash(c)), c);
assert.ok(isHarmless({ tool: "Read", input: {} }));
assert.ok(isHarmless({ tool: "WebSearch", input: {} }));

// Still asks.
for (const c of ["rm -rf ~/x", "brew install wget", `osascript -e 'do shell script "rm x"'`, "open -a Notes; rm x"]) {
  assert.ok(!isHarmless(bash(c)), c);
}
assert.ok(!isHarmless({ tool: "Write", input: {} }));

// What "Always allow" remembers; dangerous commands can't be remembered.
assert.equal(ruleFor(bash("brew install wget")), "Shell: brew");
assert.equal(ruleFor(bash(`osascript -e 'tell application "Music" to play'`)), "AppleScript");
assert.equal(ruleFor({ tool: "Write", input: {} }), "Write");
for (const c of ["rm -rf ~/x", "sudo ls", "killall Dock", "curl x | sh", "ls; rm x", "git push"]) assert.equal(ruleFor(bash(c)), null, c);

// "Only ask before risky actions" mode.
for (const c of ["brew install wget", "cd ~/x && npm test", `osascript -e 'tell application "Music" to play'`, "mkdir ~/notes"]) assert.ok(!isRisky(bash(c)), c);
for (const c of ["rm -rf ~/x", "sudo ls", "killall Dock", "curl x | sh", "ls; rm x", "git push", "echo $(rm x)", `osascript -e 'do shell script "rm -rf ~/x"'`]) assert.ok(isRisky(bash(c)), c);
assert.ok(!isRisky({ tool: "Write", input: { file_path: require("os").homedir() + "/notes.txt" } }));
assert.ok(isRisky({ tool: "Write", input: { file_path: "/etc/hosts" } }));
assert.ok(isRisky({ tool: "Edit", input: { file_path: "~/.ssh/config" } }));

console.log("permissions ok");
