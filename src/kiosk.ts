// Kiosks (box 0.36.0): touchscreen detection, the screen cookie, and the lock-down PIN.
// No Electron imports (unit-tested in test/kiosk.test.ts).

import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { ScreenCookie } from "./protocol";

// ---------------------------------------------------------------- touchscreens

/** What we need from an Electron Display. */
export interface TouchDisplay {
  touchSupport: "available" | "unavailable" | "unknown";
  internal: boolean;
}

/**
 * Which displays have a touchscreen. Chromium reports it per display; when it can't tell
 * which one but the computer has touch points (`navigator.maxTouchPoints`), it's the built-in
 * panel (a touchscreen laptop or an all-in-one).
 */
export function touchScreens(displays: TouchDisplay[], maxTouchPoints: number): boolean[] {
  const marked = displays.map((d) => d.touchSupport === "available");
  if (marked.some(Boolean) || !(maxTouchPoints > 0)) return marked;
  return displays.map((d) => d.internal && d.touchSupport !== "unavailable");
}

// ---------------------------------------------------------------- screen cookie

/** Electron's CookiesSetDetails, the parts we use. */
export interface ElectronCookie {
  url: string;
  name: string;
  value: string;
  path: string;
  httpOnly: boolean;
  secure: boolean;
  sameSite: "lax";
  expirationDate: number;
}

/** The box's cookie as Electron's session.cookies.set wants it, or why it's refused. */
export function toElectronCookie(c: unknown): { ok: true; cookie: ElectronCookie } | { ok: false; reason: string } {
  const x = c as Partial<ScreenCookie> | undefined;
  if (!x || typeof x !== "object") return { ok: false, reason: "no cookie" };
  let u: URL;
  try {
    u = new URL(String(x.url));
  } catch {
    return { ok: false, reason: "bad cookie url" };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, reason: "cookie url isn't http(s)" };
  if (typeof x.name !== "string" || !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,64}$/.test(x.name)) return { ok: false, reason: "bad cookie name" };
  if (typeof x.value !== "string" || x.value.length > 4000 || /[;\s\x00-\x1f\x7f]/.test(x.value)) return { ok: false, reason: "bad cookie value" };
  const expires = Number(x.expires);
  if (!Number.isFinite(expires) || expires <= 0) return { ok: false, reason: "bad cookie expiry" };
  const path = typeof x.path === "string" && x.path.startsWith("/") ? x.path : "/";
  return {
    ok: true,
    cookie: {
      url: u.origin,
      name: x.name,
      value: x.value,
      path,
      httpOnly: x.httpOnly !== false,
      // A Secure cookie can't be set for an http:// page: follow the page's scheme.
      secure: x.secure === true && u.protocol === "https:",
      sameSite: "lax",
      expirationDate: expires,
    },
  };
}

/** What may be logged about a cookie: never its value. */
export const cookieLog = (c: ElectronCookie) => ({ url: c.url, name: c.name, expires: new Date(c.expirationDate * 1000).toISOString() });

// ---------------------------------------------------------------- lock-down PIN

export interface PinHash {
  salt: string;
  hash: string;
}

export const PIN_RE = /^\d{4,8}$/;

export function hashPin(pin: string, salt = randomBytes(16).toString("hex")): PinHash {
  return { salt, hash: scryptSync(pin, salt, 32).toString("hex") };
}

export function pinMatches(pin: string, saved: PinHash | undefined): boolean {
  if (!saved || !PIN_RE.test(pin)) return false;
  const a = Buffer.from(hashPin(pin, saved.salt).hash, "hex");
  const b = Buffer.from(saved.hash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Wrong PINs: after 5 in a row, wait a minute (then 2, 4… up to 15) before the next try. */
export class PinGuard {
  private wrong = 0;
  private until = 0;

  constructor(private readonly now: () => number = Date.now) {}

  /** Milliseconds left before another try is allowed (0: go ahead). */
  wait(): number {
    return Math.max(0, this.until - this.now());
  }

  check(pin: string, saved: PinHash | undefined): { ok: boolean; waitMs: number } {
    const w = this.wait();
    if (w > 0) return { ok: false, waitMs: w };
    if (pinMatches(pin, saved)) {
      this.wrong = 0;
      return { ok: true, waitMs: 0 };
    }
    this.wrong++;
    if (this.wrong >= 5) this.until = this.now() + Math.min(15, 2 ** (this.wrong - 5)) * 60_000;
    return { ok: false, waitMs: this.wait() };
  }
}
