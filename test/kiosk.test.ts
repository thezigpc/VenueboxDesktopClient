import assert from "node:assert/strict";
import { test } from "node:test";
import { cookieLog, hashPin, PinGuard, pinMatches, toElectronCookie, touchScreens } from "../src/kiosk";

const box = { url: "http://192.168.1.20:7210", name: "bg_screen", value: "eyJpZCI6InZiOmQxOjEifQ.sig-_", path: "/", httpOnly: true, secure: false, sameSite: "Lax", expires: 1_900_000_000 };

test("touchScreens: Chromium's per-display answer wins", () => {
  assert.deepEqual(
    touchScreens([{ touchSupport: "unknown", internal: true }, { touchSupport: "available", internal: false }], 10),
    [false, true],
  );
});

test("touchScreens: touch points but no display says which: the built-in panel", () => {
  assert.deepEqual(touchScreens([{ touchSupport: "unknown", internal: true }, { touchSupport: "unknown", internal: false }], 10), [true, false]);
  assert.deepEqual(touchScreens([{ touchSupport: "unavailable", internal: true }], 10), [false]);
});

test("touchScreens: no touch points: nothing", () => {
  assert.deepEqual(touchScreens([{ touchSupport: "unknown", internal: true }], 0), [false]);
});

test("toElectronCookie: the box's cookie as session.cookies.set wants it", () => {
  const r = toElectronCookie(box);
  assert.ok(r.ok);
  assert.deepEqual(r.cookie, { url: "http://192.168.1.20:7210", name: "bg_screen", value: box.value, path: "/", httpOnly: true, secure: false, sameSite: "lax", expirationDate: 1_900_000_000 });
});

test("toElectronCookie: Secure only on https, origin only", () => {
  const http = toElectronCookie({ ...box, secure: true });
  assert.ok(http.ok && http.cookie.secure === false);
  const https = toElectronCookie({ ...box, url: "https://box.example/tv/1?x=1", secure: true });
  assert.ok(https.ok && https.cookie.secure === true && https.cookie.url === "https://box.example");
});

test("toElectronCookie: refuses what isn't a web cookie", () => {
  for (const bad of [undefined, { ...box, url: "file:///c:/x" }, { ...box, url: "nope" }, { ...box, name: "a b" }, { ...box, value: "x; Domain=evil" }, { ...box, expires: "soon" }]) {
    assert.equal(toElectronCookie(bad).ok, false, JSON.stringify(bad));
  }
});

test("cookieLog never carries the value", () => {
  const r = toElectronCookie(box);
  assert.ok(r.ok);
  assert.ok(!JSON.stringify(cookieLog(r.cookie)).includes(box.value));
});

test("PIN: hashed, matched, wrong ones refused", () => {
  const saved = hashPin("2468");
  assert.ok(!JSON.stringify(saved).includes("2468"));
  assert.ok(pinMatches("2468", saved));
  assert.ok(!pinMatches("2469", saved));
  assert.ok(!pinMatches("24", saved));
  assert.ok(!pinMatches("2468", undefined));
});

test("PinGuard: five wrong PINs → wait a minute, then longer", () => {
  let now = 0;
  const g = new PinGuard(() => now);
  const saved = hashPin("1234");
  for (let i = 0; i < 4; i++) assert.deepEqual(g.check("0000", saved), { ok: false, waitMs: 0 });
  assert.equal(g.check("0000", saved).waitMs, 60_000);
  assert.equal(g.check("1234", saved).ok, false, "even the right PIN waits");
  now += 60_000;
  assert.equal(g.check("0000", saved).waitMs, 120_000);
  now += 120_000;
  assert.equal(g.check("1234", saved).ok, true);
  assert.deepEqual(g.check("0000", saved), { ok: false, waitMs: 0 }, "a right PIN resets the count");
});
