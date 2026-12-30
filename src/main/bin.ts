import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// An app launched from Finder or the Start menu gets a minimal PATH, and `code` is
// often a shell alias, so every external program is resolved once to an absolute path.

const home = os.homedir();
const IS_WIN = process.platform === "win32";

const SEARCH_DIRS = IS_WIN
  ? [
      path.join(home, ".local", "bin"), // Claude Code's native installer
      path.join(process.env.APPDATA ?? path.join(home, "AppData", "Roaming"), "npm"),
      path.join(process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local"), "Programs", "Microsoft VS Code", "bin"),
      path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Microsoft VS Code", "bin"),
      path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "cmd"),
      path.join(process.env.ProgramFiles ?? "C:\\Program Files", "nodejs"),
    ]
  : [
      "/opt/homebrew/bin",
      "/usr/local/bin",
      "/usr/bin",
      "/bin",
      "/usr/sbin",
      path.join(home, ".local/bin"),
      path.join(home, ".npm-global/bin"),
      path.join(home, "bin"),
    ];

const KNOWN: Record<string, string[]> = IS_WIN
  ? {}
  : {
      code: [
        "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
        path.join(home, "Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"),
      ],
    };

// On Windows a program can be claude.exe or claude.cmd; prefer a real .exe.
const EXTENSIONS = IS_WIN ? [".exe", ".cmd", ".bat"] : [""];

const cache = new Map<string, string | null>();

function runnable(p: string): boolean {
  try {
    fs.accessSync(p, IS_WIN ? fs.constants.F_OK : fs.constants.X_OK);
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

export function which(name: string): string | null {
  if (cache.has(name)) return cache.get(name)!;
  const dirs = [...SEARCH_DIRS, ...(process.env.PATH ?? "").split(path.delimiter).filter(Boolean)];
  const candidates = [
    ...(KNOWN[name] ?? []),
    ...EXTENSIONS.flatMap((ext) => dirs.map((d) => path.join(d, name + ext))),
  ];
  const found = candidates.find(runnable) ?? null;
  cache.set(name, found);
  return found;
}

/** A PATH that includes the usual install locations, for child processes. */
export function childEnv(): NodeJS.ProcessEnv {
  const extra = SEARCH_DIRS.join(path.delimiter);
  const key = IS_WIN ? (Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ?? "Path") : "PATH";
  return { ...process.env, [key]: `${extra}${path.delimiter}${process.env[key] ?? ""}` };
}
