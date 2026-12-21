import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// An app launched from Finder gets a minimal PATH, and `code` is often a shell
// alias, so every external program is resolved once to an absolute path.

const home = os.homedir();
const SEARCH_DIRS = [
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  path.join(home, ".local/bin"),
  path.join(home, ".npm-global/bin"),
  path.join(home, "bin"),
];

const KNOWN: Record<string, string[]> = {
  code: [
    "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
    path.join(home, "Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"),
  ],
};

const cache = new Map<string, string | null>();

export function which(name: string): string | null {
  if (cache.has(name)) return cache.get(name)!;
  const candidates = [
    ...(KNOWN[name] ?? []),
    ...SEARCH_DIRS.map((d) => path.join(d, name)),
    ...(process.env.PATH ?? "").split(":").filter(Boolean).map((d) => path.join(d, name)),
  ];
  const found = candidates.find((p) => {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }) ?? null;
  cache.set(name, found);
  return found;
}

/** A PATH that includes the usual install locations, for child processes. */
export function childEnv(): NodeJS.ProcessEnv {
  const extra = SEARCH_DIRS.join(":");
  return { ...process.env, PATH: `${extra}:${process.env.PATH ?? ""}` };
}
