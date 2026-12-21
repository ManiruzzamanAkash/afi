// macOS remembers Microphone/Speech permission by the app's "designated requirement".
// Ad-hoc signatures default to a hash of this exact build, so every update looked like
// a new app and macOS asked again. Pin the requirement to the bundle id instead.
const { execFileSync } = require("node:child_process");
const path = require("node:path");

exports.default = async function afterSign(context) {
  if (context.electronPlatformName !== "darwin") return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  const id = context.packager.appInfo.id;
  execFileSync("codesign", ["--force", "-s", "-", `-r=designated => identifier "${id}"`, app], { stdio: "inherit" });
  execFileSync("codesign", ["--verify", "--deep", "--strict", app], { stdio: "inherit" });
};
