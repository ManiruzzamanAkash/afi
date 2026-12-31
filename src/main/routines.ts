import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Routine } from "../shared/types";

export const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
export type DayName = (typeof DAY_NAMES)[number];

/** A run that was due while the computer slept still happens if it is this recent. */
const CATCH_UP_MS = 3 * 60 * 60 * 1000;

/** Requests Afi runs by itself on a schedule ("every weekday at 9, check my PRs"). */
export class Routines {
  private file: string;
  private list: Routine[];

  constructor(dir: string) {
    this.file = path.join(dir, "routines.json");
    this.list = this.read();
  }

  all(): Routine[] {
    return this.list.map((r) => ({ ...r }));
  }

  add(r: Omit<Routine, "id" | "createdAt" | "lastRun" | "enabled">): Routine {
    const routine: Routine = { ...r, id: crypto.randomUUID(), createdAt: Date.now(), enabled: true };
    this.list.push(routine);
    this.save();
    return { ...routine };
  }

  update(id: string, patch: Partial<Omit<Routine, "id">>): Routine | null {
    const r = this.list.find((x) => x.id === id);
    if (!r) return null;
    Object.assign(r, patch);
    this.save();
    return { ...r };
  }

  remove(id: string): boolean {
    const before = this.list.length;
    this.list = this.list.filter((x) => x.id !== id);
    this.save();
    return this.list.length !== before;
  }

  /** Find by id or by (part of) the name. */
  find(idOrName: string): Routine | undefined {
    const q = idOrName.toLowerCase().trim();
    return this.list.find((r) => r.id === idOrName) ?? this.list.find((r) => r.name.toLowerCase().includes(q));
  }

  /** Routines whose latest scheduled time has passed and hasn't run yet. */
  due(now = new Date()): Routine[] {
    return this.list.filter((r) => {
      if (!r.enabled) return false;
      const at = lastOccurrence(r, now);
      if (!at) return false;
      return at.getTime() > (r.lastRun ?? r.createdAt) && now.getTime() - at.getTime() < CATCH_UP_MS;
    });
  }

  private read(): Routine[] {
    try {
      const v = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  }

  private save(): void {
    fs.writeFileSync(this.file, JSON.stringify(this.list, null, 2), { mode: 0o600 });
  }
}

/** The most recent scheduled time at or before `now`, looking back a week. */
export function lastOccurrence(r: Pick<Routine, "time" | "days">, now: Date): Date | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(r.time);
  if (!m) return null;
  for (let back = 0; back <= 7; back++) {
    const d = new Date(now);
    d.setDate(d.getDate() - back);
    d.setHours(Number(m[1]), Number(m[2]), 0, 0);
    if (d > now) continue;
    if (r.days.includes(DAY_NAMES[d.getDay()])) return d;
  }
  return null;
}

/** "Weekdays at 9:00", "Every day at 18:30", "Mon, Thu at 7:15". */
export function describeSchedule(r: Pick<Routine, "time" | "days">): string {
  const set = new Set(r.days);
  const days =
    set.size === 7 ? "Every day" : set.size === 5 && !set.has("sat") && !set.has("sun") ? "Weekdays" : set.size === 2 && set.has("sat") && set.has("sun") ? "Weekends"
      : DAY_NAMES.filter((d) => set.has(d)).map((d) => d[0].toUpperCase() + d.slice(1)).join(", ");
  return `${days} at ${r.time}`;
}
