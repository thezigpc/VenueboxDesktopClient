import assert from "node:assert/strict";
import { test } from "node:test";
import { captionFrame, captionScript, cleanCaption, isClear } from "../src/captions";

test("captionFrame: last 2 lines, partial, cleaned", () => {
  assert.deepEqual(captionFrame({ lines: ["a", "b", "c"], partial: " d\n e " }, 5), { lines: ["b", "c"], partial: "d e", at: 5 });
  assert.deepEqual(captionFrame({ lines: ["B 12", 7, ""] }, 5), { lines: ["B 12"], at: 5 });
  assert.equal(cleanCaption("x".repeat(400)).length, 300);
});

test("captionFrame: clear, or nothing to show, clears", () => {
  for (const m of [{ lines: ["a"], clear: true }, { lines: [] }, { lines: ["  "], partial: "" }, {}]) assert.ok(isClear(captionFrame(m)), JSON.stringify(m));
  assert.equal(isClear(captionFrame({ lines: [], partial: "N 4" })), false);
});

test("captionScript: text only as JSON data, the event and the place attribute", () => {
  const s = captionScript(captionFrame({ lines: ['</script><b>"x"'] }, 1), 8000);
  assert.ok(s.includes('"bargames:caption"') && s.includes('"data-bargames-captions"') && s.includes("setTimeout(gone,8000)"));
  assert.ok(s.endsWith(`})(${JSON.stringify({ lines: ['</script><b>"x"'], at: 1 })})`));
  assert.ok(!s.includes("innerHTML"));
});
