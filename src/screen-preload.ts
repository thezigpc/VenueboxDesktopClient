// Preload for the TV screen windows (every frame: games may sit in iframes). Sandboxed;
// exposes nothing but GameKit's flags, and only on touch screens.
//
// A screen is a touch screen (a kiosk) when the box says so (box 0.36.0: `show.touch`, staff
// switched Touch on for it on the TVs page) or when "Touch mode on every screen" is on here.
//
//   touch screen                   → taps, clicks and touch reach the page, and
//                                    window.__BARGAMES_SHARED_SCREEN__ = true (GameKit: many
//                                    people use this screen, so kiosk games forget the last
//                                    person). Typing uses the Windows touch keyboard.
//   + "big on-screen keyboard"     → also window.__BARGAMES_KEYBOARD__ = true (GameKit's
//                                    <OnScreenKeyboard />, for PCs that don't show Windows').
//   a TV nobody touches            → no flags, and pointer/touch input is dropped before the
//                                    page sees it (a stray tap or mouse click does nothing).
//
// GameKit reads the flags when it starts, so they must be in the page's own world before its
// scripts run: contextBridge does that synchronously (a plain window.x = ... here would land
// in the preload's isolated world, where the page can't see it). The input listeners below are
// registered before any page script, in the capture phase on window, so they run first.
//
// Lock-down's way out for staff: hold the top-left corner for 3 seconds (any screen, input
// dropped or not). The main process asks for the PIN, and ignores it when lock-down is off.

import { contextBridge, ipcRenderer } from "electron";

let mode: { touch?: boolean; keyboard?: boolean } = {};
try {
  mode = (ipcRenderer.sendSync("venuebox:touch-mode") as typeof mode) ?? {};
} catch {
  /* main not answering: behave as a TV nobody touches */
}
if (mode.touch === true) {
  contextBridge.exposeInMainWorld("__BARGAMES_SHARED_SCREEN__", true);
  if (mode.keyboard === true) contextBridge.exposeInMainWorld("__BARGAMES_KEYBOARD__", true);
}

// ---------------------------------------------------------------- the corner (main frame only)

const CORNER_PX = 90; // CSS px of the 1920x1080 layout
const HOLD_MS = 3000;
let hold: { timer: ReturnType<typeof setTimeout>; x: number; y: number; id: number } | undefined;

function cornerDown(e: PointerEvent) {
  if (!e.isTrusted || window.top !== window) return;
  if (e.clientX > CORNER_PX || e.clientY > CORNER_PX) return;
  cornerCancel();
  hold = {
    x: e.clientX,
    y: e.clientY,
    id: e.pointerId,
    timer: setTimeout(() => {
      hold = undefined;
      ipcRenderer.send("venuebox:corner");
    }, HOLD_MS),
  };
}
function cornerMove(e: PointerEvent) {
  if (hold && e.pointerId === hold.id && Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > 30) cornerCancel();
}
function cornerCancel() {
  if (hold) clearTimeout(hold.timer);
  hold = undefined;
}

const opts = { capture: true, passive: false } as const;
window.addEventListener("pointerdown", cornerDown, opts);
window.addEventListener("pointermove", cornerMove, opts);
window.addEventListener("pointerup", cornerCancel, opts);
window.addEventListener("pointercancel", cornerCancel, opts);

// ---------------------------------------------------------------- a TV nobody touches

if (mode.touch !== true) {
  const drop = (e: Event) => {
    if (!e.isTrusted) return; // the page's own synthetic events (and the box's remote keys) are fine
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  for (const type of ["pointerdown", "pointerup", "pointermove", "pointerover", "pointerenter", "mousedown", "mouseup", "mousemove", "mouseover", "click", "auxclick", "dblclick", "contextmenu", "touchstart", "touchmove", "touchend", "wheel", "dragstart"]) {
    window.addEventListener(type, drop, opts);
  }
}
