import assert from "node:assert/strict";
import { test } from "node:test";
import { announcementLayers, announcementScript, cleanAnnouncement } from "../src/announcement";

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
  // Box 0.47.1: seconds left win over a wrong clock's `until`.
  assert.equal(cleanAnnouncement({ text: "a", until: "2020-01-01T00:00:00.000Z", remaining: 600 }, NOW)?.until, NOW + 600_000);
  assert.equal(cleanAnnouncement({ text: "a", remaining: 0 }, NOW), null);
  assert.equal(cleanAnnouncement({ text: "a", remaining: -5, until: "2026-12-03T02:00:00.000Z" }, NOW)?.until, NOW + 3_600_000);
});

test("announcementScript: text only as JSON data, no literal </script>, null takes it down", () => {
  const a = cleanAnnouncement({ text: 'Quiz "tonight"' }, NOW);
  assert.ok(announcementScript(a).endsWith(`})(${JSON.stringify(a)})`));
  const s = announcementScript(cleanAnnouncement({ text: "</script><b>x" }, NOW));
  assert.ok(!s.includes("</script>") && s.includes("\\u003c/script>"));
  assert.ok(!s.includes("innerHTML"));
  assert.ok(announcementScript(null).endsWith("})(null)"));
});

test("announcementLayers: the page whenever a page shows, above the player while a video plays", () => {
  const a = cleanAnnouncement({ text: "Bingo at 9" }, NOW);
  assert.deepEqual(announcementLayers(a, false, true), { page: true, overlay: false });
  assert.deepEqual(announcementLayers(a, true, true), { page: true, overlay: true }, "the page copy waits under the video");
  assert.deepEqual(announcementLayers(a, true, false), { page: false, overlay: true }, "a video over our own view");
  assert.deepEqual(announcementLayers(a, false, false), { page: false, overlay: false }, "no page showing: nothing");
  assert.deepEqual(announcementLayers(null, true, true), { page: false, overlay: false });
});
