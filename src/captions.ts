// Box 0.40.0: live captions (a host's mic, transcribed by an app such as Venuebox Captions) over
// what a screen shows. Each "caption" message is the whole state. The page gets the frame as a
// window event ("bargames:caption"); unless it places captions itself (<html
// data-bargames-captions="place">) a bar is drawn over its bottom. Mirrors the box's own
// captionScript (GameBroker apps/broker/src/captions.ts). Never log or store the text.
// No Electron imports (unit-tested).

/** The bar goes this long after the last caption message. */
export const CAPTION_FADE_MS = 8000;
const MAX_TEXT = 300;
const CAPTION_EVENT = "bargames:caption";
const CAPTION_PLACE_ATTR = "data-bargames-captions";
const CAPTION_BOTTOM_VAR = "--bargames-caption-bottom";

export interface CaptionFrame {
  lines: string[];
  partial?: string;
  clear?: boolean;
  at: number;
}

/** Tidies caption text: one line, no control characters, at most 300 characters. */
export function cleanCaption(text: unknown): string {
  if (typeof text !== "string") return "";
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
}

/** The frame for a caption message: the last 2 lines, the partial; clear when there's nothing. */
export function captionFrame(msg: { lines?: unknown; partial?: unknown; clear?: unknown }, now = Date.now()): CaptionFrame {
  const lines = (Array.isArray(msg.lines) ? msg.lines : []).map(cleanCaption).filter(Boolean).slice(-2);
  const partial = cleanCaption(msg.partial);
  if (msg.clear === true || (!lines.length && !partial)) return { lines: [], clear: true, at: now };
  return { lines, ...(partial ? { partial } : {}), at: now };
}

/** Nothing to draw: the bar goes. */
export function isClear(f: CaptionFrame): boolean {
  return f.clear === true || (!f.lines.length && !f.partial);
}

/**
 * The script a page runs for one frame: dispatches the event, then draws (or removes) the bar
 * unless the page places captions itself. Self-contained; safe to run again and again.
 * fadeMs: when the page removes the bar by itself (the app clears it too).
 */
export function captionScript(frame: CaptionFrame, fadeMs = CAPTION_FADE_MS): string {
  return `(function(f){var d=document,h=d.documentElement;if(!h)return;
try{window.dispatchEvent(new CustomEvent(${JSON.stringify(CAPTION_EVENT)},{detail:f}))}catch(e){}
var V=${JSON.stringify(CAPTION_BOTTOM_VAR)},el=d.getElementById("bargames-captions");
function gone(){var x=d.getElementById("bargames-captions");if(x)x.remove();h.style.setProperty(V,"0px")}
clearTimeout(window.__bgCapT);
if(h.getAttribute(${JSON.stringify(CAPTION_PLACE_ATTR)})==="place"||f.clear||(!f.lines.length&&!f.partial)){gone();return}
if(!el){el=d.createElement("div");el.id="bargames-captions";el.setAttribute("aria-live","polite");el.setAttribute("role","status");
el.style.cssText="position:fixed;left:0;right:0;bottom:var(--bargames-announcement-bottom,0px);z-index:2147483646;box-sizing:border-box;padding:.3em 4vw .4em;background:rgba(0,0,0,.84);color:#fff;font:600 clamp(22px,3.3vw,72px)/1.25 var(--bargames-font,system-ui,sans-serif);text-align:center;pointer-events:none;text-shadow:0 2px 4px #000;transition:opacity .3s";
(d.body||h).appendChild(el)}
var rows=f.partial?f.lines.slice(-1).concat([f.partial]):f.lines.slice(-2);
el.textContent="";
for(var i=0;i<rows.length;i++){var r=d.createElement("div");r.textContent=rows[i];r.style.cssText="overflow:hidden;text-overflow:ellipsis;white-space:nowrap"+(f.partial&&i===rows.length-1?";opacity:.85":"");el.appendChild(r)}
h.style.setProperty(V,el.offsetHeight+"px");
window.__bgCapT=setTimeout(gone,${Math.max(0, Math.round(fadeMs))});
})(${JSON.stringify(frame)})`;
}
