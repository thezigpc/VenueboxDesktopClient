// Screen ids the box keeps settings under (name, group, Touch, what it shows). Electron's
// display.id is Windows' number for the monitor, which changes after sleep, a dock, a driver
// update or a Remote Desktop session. These ids don't:
//
//   the primary display        → "main" (a one-screen PC: always "main")
//   a built-in panel otherwise → "internal"
//   any other monitor          → "x-" + 8 hex of its name (EDID, e.g. "LG TV SSCR2"),
//                                "-2", "-3"… for identical monitors, left to right
//
// Not the size: changing a TV's resolution keeps its id. Swapping which monitor is primary in
// Windows' display settings swaps "main" with that one. No Electron imports (unit-tested).

import { createHash } from "node:crypto";

export interface IdDisplay {
  id: number;
  label: string;
  internal: boolean;
  bounds: { x: number; y: number };
}

export function screenIds(displays: IdDisplay[], primaryId: number): string[] {
  const ids = displays.map(() => "");
  const primary = displays.findIndex((d) => d.id === primaryId);
  ids[primary >= 0 ? primary : 0] = "main";
  const internal = displays.findIndex((d, i) => !ids[i] && d.internal);
  if (internal >= 0) ids[internal] = "internal";
  const rest = displays
    .map((d, i) => ({ d, i }))
    .filter(({ i }) => !ids[i])
    .sort((a, b) => a.d.bounds.x - b.d.bounds.x || a.d.bounds.y - b.d.bounds.y);
  const seen = new Map<string, number>();
  for (const { d, i } of rest) {
    const name = (d.label || "").trim().toLowerCase() || (d.internal ? "internal" : "display");
    const base = `x-${createHash("sha256").update(name).digest("hex").slice(0, 8)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    ids[i] = n === 1 ? base : `${base}-${n}`;
  }
  return ids;
}
