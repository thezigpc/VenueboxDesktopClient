import assert from "node:assert/strict";
import { test } from "node:test";
import { isVolumeKey, parseReply, parseWpctl, stepLevel, volumeText } from "../src/volume";

test("stepLevel: snaps to the step, stays in 0–100", () => {
  assert.equal(stepLevel(40, 1), 44);
  assert.equal(stepLevel(40, -1), 36);
  assert.equal(stepLevel(41, 1), 44, "an odd level set elsewhere lands on the step");
  assert.equal(stepLevel(41, -1), 40);
  assert.equal(stepLevel(98, 1), 100);
  assert.equal(stepLevel(100, 1), 100);
  assert.equal(stepLevel(2, -1), 0);
  assert.equal(stepLevel(0, -1), 0);
});

test("parse the Windows helper and wpctl", () => {
  assert.deepEqual(parseReply("40 0\r"), { level: 40, muted: false });
  assert.deepEqual(parseReply("100 1"), { level: 100, muted: true });
  assert.equal(parseReply("err no device"), undefined);
  assert.equal(parseReply(""), undefined);
  assert.deepEqual(parseWpctl("Volume: 0.40\n"), { level: 40, muted: false });
  assert.deepEqual(parseWpctl("Volume: 0.55 [MUTED]\n"), { level: 55, muted: true });
});

test("volume keys and text", () => {
  assert.ok(isVolumeKey("VolumeUp") && isVolumeKey("VolumeDown") && isVolumeKey("VolumeMute"));
  assert.equal(isVolumeKey("Up"), false);
  assert.equal(volumeText({ level: 40, muted: false }), "Volume 40%");
  assert.equal(volumeText({ level: 40, muted: true }), "Muted");
});
