// Box 0.47.0: an announcement staff aimed at some TVs ("Bingo at 9"). Pages can't tell which TV
// they're on, so this app draws the bar on its own screens. Each "announcement" message is the
// whole state. The script is the box's own (GameBroker apps/broker/src/tvAnnouncement.ts), so
// pages look the same on every kind of TV. Never log the text.
// No Electron imports (unit-tested).

const MAX_TEXT = 400;
const COLOR = /^#[0-9a-f]{3,8}$/i;
const DEFAULT_BG = "#101528";
const DEFAULT_FG = "#f4f6ff";

export interface Announcement {
  text: string;
  bottom: boolean;
  /** Epoch milliseconds; 0 = until cleared. */
  until: number;
  bg: string;
  fg: string;
}

/** Tidies announcement text: one line, no control characters, at most 400 characters. */
function cleanText(text: unknown): string {
  if (typeof text !== "string") return "";
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
}

function color(value: unknown, fallback: string): string {
  return typeof value === "string" && COLOR.test(value) ? value : fallback;
}

/** What to draw for an announcement message; null = take it down (clear, no text, or past `until`). */
export function cleanAnnouncement(msg: { text?: unknown; position?: unknown; until?: unknown; remaining?: unknown; colors?: unknown; clear?: unknown }, now = Date.now()): Announcement | null {
  const text = cleanText(msg.text);
  // Box 0.47.1: `remaining` (seconds left when sent) wins over `until`, which needs this PC's clock to be right.
  const left = typeof msg.remaining === "number" && Number.isFinite(msg.remaining) && msg.remaining >= 0 ? msg.remaining : undefined;
  const until = left !== undefined ? now + Math.round(left * 1000) : (typeof msg.until === "string" && Date.parse(msg.until)) || 0;
  if (msg.clear === true || !text || (until && until <= now)) return null;
  const colors = (msg.colors ?? {}) as { background?: unknown; text?: unknown };
  return { text, bottom: msg.position === "bottom", until, bg: color(colors.background, DEFAULT_BG), fg: color(colors.text, DEFAULT_FG) };
}

/**
 * Box 0.48.0: where the bar goes. In the page whenever one is showing (under a video it's hidden,
 * and it's already there when the video ends); also in the layer above the player while a video
 * plays. Never on our own status/error/black view (no page showing).
 */
export function announcementLayers(a: Announcement | null, videoPlaying: boolean, pageShowing: boolean): { page: boolean; overlay: boolean } {
  return { page: Boolean(a) && pageShowing, overlay: Boolean(a) && videoPlaying };
}

/**
 * The script a page runs: draws, updates or removes (null) the bar. Self-contained; safe to run
 * again and again.
 */
export function announcementScript(a: Announcement | null): string {
  return `(function(a){var d=document,h=d.documentElement,el=d.getElementById("bargames-tv-announcement");
function off(){var e=d.getElementById("bargames-tv-announcement");if(e)e.remove();if(h&&h.dataset.bgTvAnn){h.style.removeProperty("--bargames-announcement-bottom");delete h.dataset.bgTvAnn}}
if(!a||(a.until&&a.until<=Date.now())){off();return}
if(!d.body)return;
if(!el){el=d.createElement("div");el.id="bargames-tv-announcement";el.setAttribute("role","status");d.body.appendChild(el)}
if(el.textContent!==a.text)el.textContent=a.text;
el.style.cssText="position:fixed;left:0;right:0;"+(a.bottom?"bottom:0;":"top:0;")+"z-index:2147483647;box-sizing:border-box;padding:.45em 4vw;margin:0;background:"+a.bg+";color:"+a.fg+";font:700 clamp(20px,2.6vw,60px)/1.25 var(--bargames-font,system-ui,sans-serif);text-align:center;box-shadow:0 2px 14px rgba(0,0,0,.45);pointer-events:none";
if(a.bottom){h.style.setProperty("--bargames-announcement-bottom",el.offsetHeight+"px");h.dataset.bgTvAnn="1"}else if(h.dataset.bgTvAnn){h.style.removeProperty("--bargames-announcement-bottom");delete h.dataset.bgTvAnn}
clearTimeout(window.__bgTvAnnT);if(a.until)window.__bgTvAnnT=setTimeout(off,Math.max(0,a.until-Date.now()));
})(${JSON.stringify(a).replace(/</g, "\\u003c")})`;
}
