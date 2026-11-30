import assert from "node:assert/strict";
import { test } from "node:test";
import { screenIds, type IdDisplay } from "../src/screen-ids";

const d = (id: number, label: string, x: number, internal = false): IdDisplay => ({ id, label, internal, bounds: { x, y: 0 } });
const ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

test("one screen is main, whatever Windows numbers it", () => {
  assert.deepEqual(screenIds([d(1137952543, "Built-in", 0, true)], 1137952543), ["main"]);
  assert.deepEqual(screenIds([d(1017353756, "Built-in", 0, true)], 1017353756), ["main"]);
  assert.deepEqual(screenIds([d(5, "RDP", 0)], 5), ["main"], "a Remote Desktop session too");
});

test("laptop + TV: the panel stays main when the TV is plugged in, the TV gets its own id", () => {
  const ids = screenIds([d(1, "", 0, true), d(2, "LG TV SSCR2", 1920)], 1);
  assert.equal(ids[0], "main");
  assert.match(ids[1], /^x-[0-9a-f]{8}$/);
  // Windows renumbers both after sleep: same ids.
  assert.deepEqual(screenIds([d(77, "", 0, true), d(88, "LG TV SSCR2", 1920)], 77), ids);
});

test("TV as primary: the built-in panel is internal", () => {
  assert.deepEqual(screenIds([d(2, "LG TV", 0), d(1, "", 1920, true)], 2), ["main", "internal"]);
});

test("identical monitors: numbered left to right, order of the list doesn't matter", () => {
  const a = screenIds([d(1, "Dell", 0), d(2, "Samsung", 1920), d(3, "Samsung", 3840)], 1);
  const b = screenIds([d(3, "Samsung", 3840), d(1, "Dell", 0), d(2, "Samsung", 1920)], 1);
  assert.equal(a[1] + "-2", a[2]);
  assert.deepEqual([b[1], b[2], b[0]], a);
  assert.equal(new Set(a).size, 3);
});

test("ids keep to the box's rules", () => {
  for (const id of screenIds([d(1, "x", 0), d(2, "Ünïcødé TV / 4K", 1), d(3, "", 2), d(4, "", 3, true)], 1)) assert.match(id, ID_RE);
});
