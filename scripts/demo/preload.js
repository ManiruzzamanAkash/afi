// A stand-in for Afi's real bridge, for recording the demo: same API, no main process.
const { contextBridge, ipcRenderer } = require("electron");
const settings = {
  engine: "claude-code", model: "claude-opus-5-5", effort: "medium", hotkey: "Alt+Space", speakReplies: false,
  autoApprove: false, allowRules: [], askOnlyRisky: true, listenSeconds: 0, defaultCwd: "~/workspace",
  whisperModel: "", openAtLogin: true, accessSetupDone: true, wakeWord: true, voice: "Samantha", userName: "Akash",
};
const ok = () => Promise.resolve();
contextBridge.exposeInMainWorld("afi", {
  send: ok, stop: ok, reset: ok, answerConfirm: ok, hide: ok, clearApiKey: ok, openExternal: ok, togglePanel: ok, testVoice: ok,
  transcribe: () => Promise.resolve({ text: "" }),
  getSettings: () => Promise.resolve(settings),
  saveSettings: () => Promise.resolve(settings),
  status: () => Promise.resolve({ auth: "ok", engine: "claude-code", claudeCode: "ready", voice: "ok", voiceHint: "" }),
  platform: "darwin",
  accessStatus: () => Promise.resolve({}),
  requestAccess: () => Promise.resolve({}),
  saveApiKey: () => Promise.resolve({ ok: true }),
  voices: () => Promise.resolve(["Samantha"]),
  onEvent(cb) {
    const h = (_e, ev) => cb(ev);
    ipcRenderer.on("afi:event", h);
    return () => ipcRenderer.removeListener("afi:event", h);
  },
  onShown: () => () => undefined,
});
