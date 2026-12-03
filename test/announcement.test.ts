import assert from "node:assert/strict";
import { test } from "node:test";
import { announcementScript, cleanAnnouncement } from "../src/announcement";

const NOW = Date.parse("2026-12-03T01:00:00.000Z");

test("cleanAnnouncement: cleaned text, defaults, position", () => {
  assert.deepEqual(cleanAnnouncement({ text: " Bingo\n at\u00009 " }, NOW), { text: "Bingo at 9", bottom: false, until: 0, bg: "#101528", fg: "#f4f6ff" });
  assert.equal(cleanAnnouncement({ text: "x".repeat(500) }, NOW)?.text.length, 400);
  assert.equal(cleanAnnouncement({ text: "a", position: "bottom" }, NOW)?.bottom, true);
  assert.equal(cleanAnnouncement({ text: "a", position: "top" }, NOW)?.bottom, false);
});

test("cleanAnnouncement: only # hex colours", () => {
  const bad = cleanAnnouncement({ text: "a", colors: { background: "red", text: "javascript:x" } }, NOW);
  assert.deepEqual([bad?.bg, bad?.fg], ["#101528", "#f4f6ff"]);
  const good = cleanAnnouncement({ text: "a", colors: { background: "#f2b33d", text: "#111" } }, NOW);
  assert.deepEqual([good?.bg, good?.fg], ["#f2b33d", "#111"]);
});

test("cleanAnnouncement: clear, no text or a past until take it down; until is kept", () => {
  for (const m of [{ text: "a", clear: true }, { clear: true }, { text: "  \n " }, {}, { text: "a", until: "2026-12-03T01:00:00.000Z" }, { text: "a", until: "2026-12-02T00:00:00.000Z" }])
    assert.equal(cleanAnnouncement(m, NOW), null, JSON.stringify(m));
  assert.equal(cleanAnnouncement({ text: "a", until: "2026-12-03T02:00:00.000Z" }, NOW)?.until, NOW + 3_600_000);
  assert.equal(cleanAnnouncement({ text: "a", until: "soon" }, NOW)?.until, 0);
});

test("announcementScript: text only as JSON data, no literal </script>, null takes it down", () => {
  const a = cleanAnnouncement({ text: 'Quiz "tonight"' }, NOW);
  assert.ok(announcementScript(a).endsWith(`})(${JSON.stringify(a)})`));
  const s = announcementScript(cleanAnnouncement({ text: "</script><b>x" }, NOW));
  assert.ok(!s.includes("</script>") && s.includes("\\u003c/script>"));
  assert.ok(!s.includes("innerHTML"));
  assert.ok(announcementScript(null).endsWith("})(null)"));
});
