// Tests the "Hey Afi" state machine with scripted transcripts and a fake clock.
const assert = require("node:assert/strict");
const { WakeMachine, afterWakeWord, isInterruption } = require("../dist/main/wake");

assert.equal(afterWakeWord("Hey Afi"), "");
assert.equal(afterWakeWord("hey, Affy open Safari"), "open safari");
assert.equal(afterWakeWord("Okay Avi what's the time"), "what's the time");
assert.equal(afterWakeWord("I'm working on a fix"), null);
assert.equal(afterWakeWord("they after all"), null);
assert.equal(afterWakeWord("AFI"), "");
assert.equal(afterWakeWord("Afi open Safari"), "open safari");
assert.equal(afterWakeWord("hey fee"), "");
assert.equal(afterWakeWord("Hey FE"), "");
assert.equal(afterWakeWord("AFE"), "");
assert.equal(afterWakeWord("Happy"), "");
assert.equal(afterWakeWord("Hey auntie"), "");
assert.equal(afterWakeWord("I am happy today"), null);
assert.equal(afterWakeWord("a cup of coffee"), null);

const kinds = (acts) => acts.filter((a) => a.type !== "helper").map((a) => a.type + ("text" in a ? `:${a.text}` : ""));

// 1. "Hey Afi" then silence: greet, then the request after the greeting.
let m = new WakeMachine();
m.listenForWake();
assert.deepEqual(kinds(m.onTranscript("so anyway", 0)), []);
assert.deepEqual(kinds(m.onTranscript("so anyway hey Afi", 100)), ["wake"]);
assert.deepEqual(kinds(m.tick(800)), []);
assert.deepEqual(kinds(m.tick(1400)), ["greet"]);
assert.deepEqual(kinds(m.tick(1600)), []); // greets once, keeps listening
assert.equal(m.state, "afterWake");
assert.deepEqual(kinds(m.onTranscript("so anyway hey Afi open", 3500)), ["heard:open"]);
assert.deepEqual(kinds(m.onTranscript("so anyway hey Afi open Safari", 3900)), ["heard:open safari"]);
assert.deepEqual(kinds(m.tick(4500)), []);
assert.deepEqual(kinds(m.tick(5400)), []);
assert.deepEqual(kinds(m.tick(5950)), ["command:open safari"]);
assert.equal(m.state, "paused");

// 1a. The recognizer starts a fresh transcript after "Hey Afi": that's the request.
m = new WakeMachine();
m.idleMs = 0;
m.listenForWake();
assert.deepEqual(kinds(m.onTranscript("Hey Afi", 0)), ["wake"]);
assert.deepEqual(kinds(m.tick(1300)), ["greet"]);
assert.deepEqual(kinds(m.onTranscript("What's in", 5000)), ["heard:what's in"]);
assert.deepEqual(kinds(m.onTranscript("What's in standup today", 5400)), ["heard:what's in standup today"]);
assert.deepEqual(kinds(m.tick(7500)), ["command:what's in standup today"]);

// 1b. "Hey Afi" and then nothing: back to waiting.
m = new WakeMachine();
m.idleMs = 0; // default setting: keep listening until "bye"/Esc
m.listenForWake();
m.onTranscript("hey Afi", 0);
assert.deepEqual(kinds(m.tick(600_000)).filter((k) => k !== "greet"), []);
m = new WakeMachine();
m.idleMs = 30_000;
m.listenForWake();
m.onTranscript("hey Afi", 0);
assert.deepEqual(kinds(m.tick(29_000)), ["greet"]);
assert.deepEqual(kinds(m.tick(30_100)), ["timeout"]);
assert.equal(m.state, "wake");

// 2. One breath: "Hey Afi, what's on my calendar" -> command without a greeting.
m = new WakeMachine();
m.listenForWake();
assert.deepEqual(kinds(m.onTranscript("Hey Afi what's", 0)), ["wake", "heard:what's"]);
assert.deepEqual(kinds(m.onTranscript("Hey Afi what's on my calendar", 600)), ["heard:what's on my calendar"]);
assert.deepEqual(kinds(m.tick(1500)), []);
assert.deepEqual(kinds(m.tick(2700)), ["command:what's on my calendar"]);

// 2b. A sentence that isn't finished ("...and") gets more time.
m = new WakeMachine();
m.listenForCommand(0);
m.onTranscript("open safari and", 100);
assert.deepEqual(kinds(m.tick(2500)), []);
assert.equal(m.hearing, true);
m.onTranscript("open safari and go to gmail", 3000);
assert.deepEqual(kinds(m.tick(5100)), ["command:open safari and go to gmail"]);

// 3. Greeted but silent: time out and go back to waiting for "Hey Afi".
m = new WakeMachine();
m.idleMs = 8000;
m.listenForCommand(0);
assert.deepEqual(kinds(m.tick(7000)), []);
assert.deepEqual(kinds(m.tick(8100)), ["timeout"]);
assert.equal(m.state, "wake");

// 4. Talking over Afi. Its own voice (echoed into the mic) must not stop it.
const story = "Once upon a time a fox found a key. Okay, said the owl, let's open the door.";
assert.equal(isInterruption("Once upon a time a fox found a key", story), false);
assert.equal(isInterruption("Okay said the owl", story), false);
assert.equal(isInterruption("a fox found a key OK got it", story), true);
assert.equal(isInterruption("Stop", story), true);
assert.equal(isInterruption("hey Afi", story), true);
const advice = "If you feel stuck, stop and take a break. Got it? Drink water.";
assert.equal(isInterruption("if you feel stuck stop and take a break", advice), false);
assert.equal(isInterruption("drink water stop", advice), true);
assert.equal(isInterruption("drink water got it", advice), true);
assert.equal(isInterruption("got it", advice), false); // at the very start it could be Afi's own echo
assert.equal(isInterruption("Got it", story), true);
m = new WakeMachine();
m.listenWhileSpeaking(story);
assert.deepEqual(kinds(m.onTranscript("once upon a time", 0)), []);
assert.deepEqual(kinds(m.onTranscript("once upon a time stop", 500)), ["interrupt"]);
assert.equal(m.state, "paused");

console.log("wake word ok");

// Background talk in a conversation. Speech without "Afi" counts only right after Afi
// spoke; a lone word that isn't a reply ("kurt") is ignored; "Afi ..." always works.
{
  const { FOLLOW_UP_MS } = require("../dist/main/wake");
  const w = new WakeMachine();
  w.idleMs = 300_000;
  w.listenForCommand(0);
  assert.deepEqual(kinds(w.onTranscript("kurt", 1000)), ["heard:kurt"]);
  assert.deepEqual(kinds(w.tick(3100)), ["ignored"]);
  assert.equal(w.state, "command");
  assert.deepEqual(kinds(w.onTranscript("yes", 4000)), ["heard:yes"]);
  assert.deepEqual(kinds(w.tick(6100)), ["command:yes"]);
  w.listenForCommand(10_000);
  assert.deepEqual(kinds(w.onTranscript("go to Facebook", 12_000)), ["heard:go to facebook"]);
  assert.deepEqual(kinds(w.tick(14_100)), ["command:go to facebook"]);
  w.listenForCommand(20_000);
  const late = 20_000 + FOLLOW_UP_MS + 1000;
  assert.deepEqual(kinds(w.onTranscript("my ChatGPT is the hundred dollar subscription", late)), [], "someone else talking, later");
  assert.deepEqual(kinds(w.tick(late + 5000)), []);
  assert.deepEqual(kinds(w.onTranscript("my ChatGPT is the hundred dollar subscription Afi open Slack", late + 6000)), ["heard:open slack"]);
  assert.deepEqual(kinds(w.tick(late + 8100)), ["command:open slack"]);
  w.listenForCommand(100_000);
  assert.deepEqual(kinds(w.onTranscript("Afi", 130_000)), ["heard:"].slice(0, 0));
  assert.deepEqual(kinds(w.onTranscript("Afi stop", 130_500)), ["heard:stop"]);
  assert.deepEqual(kinds(w.tick(132_600)), ["command:stop"]);
  console.log("background talk ignored ok");
}

