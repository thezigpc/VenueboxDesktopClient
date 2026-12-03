// One full-screen window per attached display. Each one is a TV on the box: it shows what the
// box sends (a TV page URL), or a local status page (pairing code, "connecting…", or black).

import { BrowserWindow, ipcMain, screen, type Display } from "electron";
import { join } from "node:path";
import { announcementLayers, announcementScript, cleanAnnouncement, type Announcement } from "./announcement";
import { captionFrame, captionScript, CAPTION_FADE_MS, isClear, type CaptionFrame } from "./captions";
import { cookieLog, toElectronCookie, touchScreens } from "./kiosk";
import { screenIds } from "./screen-ids";
import type { Screen, ScreenCookie, StateMsg } from "./protocol";
import { checkShowUrl, navigationAllowed } from "./urls";
import { viewportFor, type ViewportInfo } from "./viewport";
import { isHdrColorSpace } from "./video-caps";

/** What windows that aren't showing a game display. Undefined → plain black. */
export interface StatusView {
  title: string;
  detail?: string;
  code?: string;
}

interface Tv {
  id: string;
  display: Display;
  win: BrowserWindow;
  /** The URL the box asked for; undefined → off (status page / black). */
  url?: string;
  title?: string;
  state: StateMsg["status"];
  detail?: string;
  /** The window shows our own status page, not the box's URL. */
  local: boolean;
  retry?: NodeJS.Timeout;
  hang?: NodeJS.Timeout;
  label?: string;
  index: number;
  /** The zoom applied and what pages should see (1920x1080 CSS at the panel's pixels). */
  viewport?: ViewportInfo;
  /** What the last page actually reported (innerWidth/innerHeight/devicePixelRatio). */
  measured?: { w: number; h: number; dpr: number };
  /** Box 0.36.0: staff switched Touch on for this screen (show.touch): a kiosk. */
  kiosk: boolean;
  /** Counts shows: a cookie that's still being set doesn't load a page the box replaced. */
  seq: number;
  /** The volume overlay over this screen (made on the first volume key, then reused). */
  volumeWin?: BrowserWindow;
  volumeHide?: NodeJS.Timeout;
  /** The latest volume to show: presses while the overlay is still loading show only this. */
  volumeCall?: string;
  volumeReady?: boolean;
  /** Box 0.40.0: the live captions drawn now (kept in memory only, for a page that reloads). */
  caption?: CaptionFrame;
  captionTimer?: NodeJS.Timeout;
  /** Box 0.47.0: the announcement up on this screen (in memory only, for a page that reloads). */
  announcement?: Announcement;
  announcementTimer?: NodeJS.Timeout;
  /** Box 0.48.0: a video plays over this screen (coverForVideo). */
  video: boolean;
  /** The announcement bar above the video player: a bar-sized window, never focusable. */
  annWin?: BrowserWindow;
  annReady?: Promise<void>;
  annSeq: number;
  annRaise?: NodeJS.Timeout;
}

const STATIC = join(__dirname, "..", "..", "static");
const HIDE_CURSOR = "*, *::before, *::after { cursor: none !important; }";
// Touch mode: no pinch zoom (pan only) and no overscroll gestures (swipe back, pull to refresh).
// touch-action combines down the tree, so elements that ask for "none" (drag games) still get it.
const TOUCH_CSS = "html, body { touch-action: pan-x pan-y !important; overscroll-behavior: none !important; }";
const RETRY_MS = 10_000;
/** The longest setTimeout can wait (2^31-1 ms, ~24.8 days). */
const MAX_TIMER_MS = 2_147_483_647;
/**
 * A display that goes away stays on the box's list this long: a TV switched off or in HDMI
 * standby looks like an unplug on Windows, and often comes back within seconds.
 */
export const AWAY_GRACE_MS = 45_000;

/** A screen whose display went away a moment ago: what the box sees, and what it showed. */
interface Away {
  screen: Screen;
  url?: string;
  title?: string;
  kiosk: boolean;
  timer: NodeJS.Timeout;
}
const MAX_PREVIEW_B64 = 270_000; // ≈200 KB of JPEG

const guarded = new WeakSet<Electron.Session>();

export class ScreenManager {
  private readonly tvs = new Map<string, Tv>();
  private status?: StatusView;
  private touch = false;
  /** Touch mode's option: GameKit's big on-screen keyboard instead of Windows' touch keyboard. */
  private bigKeyboard = false;
  /** Lock-down: screens refuse to close in windowed development too (they always do full screen). */
  private locked = false;
  /** Quitting (or installing an update): screens may close. */
  private closing = false;
  /** navigator.maxTouchPoints, for computers whose displays don't say which one is touch. */
  private touchPoints = 0;
  private volumeNote?: string;
  private volumeReport?: NodeJS.Timeout;
  private readonly away = new Map<string, Away>();
  /** The list the box was last told (sync() says when it changes). */
  private reported = "";

  constructor(
    private readonly o: {
      windowed: boolean;
      report: (m: StateMsg) => void;
      log: (msg: string, extra?: Record<string, unknown>) => void;
      touchMode?: boolean;
      bigKeyboard?: boolean;
      /** Lock-down's way out: someone held a screen's top-left corner for 3 seconds. */
      corner?: (screen: string) => void;
      /**
       * Box 0.48.0: an announcement bar is over this screen's video at the top, this fraction of
       * the screen high (0: none, or at the bottom), so the player's own messages move below it.
       */
      annOverVideo?: (screen: string, topFraction: number) => void;
      /** The screen list changed by itself (a display stayed away past the grace period). */
      changed?: () => void;
    },
  ) {
    this.touch = Boolean(o.touchMode);
    this.bigKeyboard = Boolean(o.bigKeyboard);
    // The screen preload asks this before each page's scripts run (src/screen-preload.ts).
    ipcMain.on("venuebox:touch-mode", (e) => {
      const tv = this.bySender(e.sender);
      const touch = Boolean(tv && this.isTouch(tv));
      e.returnValue = { touch, keyboard: touch && this.bigKeyboard };
    });
    ipcMain.on("venuebox:corner", (e) => {
      const tv = this.bySender(e.sender);
      if (tv) this.o.corner?.(tv.id);
    });
  }

  private bySender(wc: Electron.WebContents): Tv | undefined {
    for (const tv of this.tvs.values()) if (!tv.win.isDestroyed() && tv.win.webContents === wc) return tv;
    return undefined;
  }

  /** A kiosk: the box switched Touch on for it, or "Touch mode on every screen" is on here. */
  private isTouch(tv: Tv): boolean {
    return tv.kiosk || this.touch;
  }

  /** Lock-down on or off (the screens refuse to close while it's on). */
  setLocked(on: boolean) {
    this.locked = on;
  }

  /** Quitting or installing an update: let the screens close. */
  allowClose() {
    this.closing = true;
  }

  /** navigator.maxTouchPoints from the renderer (src/main.ts probes it at start). */
  setTouchPoints(n: number) {
    this.touchPoints = n;
  }

  get touchMode(): boolean {
    return this.touch;
  }

  get bigKeyboardOn(): boolean {
    return this.bigKeyboard;
  }

  /** Touch mode and its keyboard option; pages reload so they see the change. */
  setTouchMode(on: boolean, bigKeyboard = this.bigKeyboard) {
    if (on === this.touch && bigKeyboard === this.bigKeyboard) return;
    this.touch = on;
    this.bigKeyboard = bigKeyboard;
    this.o.log("touch mode", { on, bigKeyboard });
    for (const tv of this.tvs.values()) {
      if (tv.win.isDestroyed()) continue;
      this.applyTouch(tv);
      tv.win.webContents.reload(); // the flags are read when a page starts
    }
  }

  private applyTouch(tv: Tv) {
    // Pinch zoom (visual zoom) only; our 1920x1080 layout zoom is separate (applyZoom).
    void tv.win.webContents.setVisualZoomLevelLimits(1, this.isTouch(tv) ? 1 : 3).catch(() => {});
  }

  /** The screens as the box sees them: the attached displays, plus any away for under 45 s. */
  list(): Screen[] {
    const here = this.attached();
    const ids = new Set(here.map((s) => s.id));
    return [...here, ...[...this.away.values()].filter((a) => !ids.has(a.screen.id)).map((a) => a.screen)];
  }

  /** The screen's display is attached right now (not just remembered for a moment). */
  present(id: string): boolean {
    return this.tvs.has(id);
  }

  private attached(): Screen[] {
    const displays = this.displays();
    const names = displays.map((d, i) => displayName(d, i));
    const touch = touchScreens(displays, this.touchPoints);
    const ids = this.ids(displays);
    return displays.map((d, i) => ({
      id: ids[i],
      // Two monitors of the same model: "LG TV (1)", "LG TV (2)".
      name: names.filter((n) => n === names[i]).length > 1 ? `${names[i].slice(0, 54)} (${i + 1})` : names[i],
      w: Math.round(d.size.width * d.scaleFactor),
      h: Math.round(d.size.height * d.scaleFactor),
      ...(d.displayFrequency > 0 ? { hz: Math.round(d.displayFrequency) } : {}),
      ...(touch[i] ? { touch: true } : {}),
    }));
  }

  /** Local view for the settings window. */
  view() {
    return this.list().map((s) => {
      const tv = this.tvs.get(s.id);
      return { ...s, label: tv?.label, showing: tv?.url ?? "", title: tv?.title, state: tv?.state ?? "off", detail: tv?.detail, viewport: tv?.viewport, measured: tv?.measured, kiosk: Boolean(tv && this.isTouch(tv)) };
    });
  }

  /** Ids that survive Windows renumbering its monitors (src/screen-ids.ts). */
  private ids(displays: Display[]): string[] {
    return screenIds(displays, screen.getPrimaryDisplay().id);
  }

  /** The display a screen id is on now. */
  displayFor(id: string): Display | undefined {
    const displays = this.displays();
    return displays[this.ids(displays).indexOf(id)];
  }

  private displays(): Display[] {
    // Primary first, then left to right, top to bottom: stable "Screen 1, 2, 3" names.
    const primary = screen.getPrimaryDisplay().id;
    return screen
      .getAllDisplays()
      .sort((a, b) => Number(b.id === primary) - Number(a.id === primary) || a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y)
      .slice(0, 16);
  }

  /** Matches windows to the attached displays. Returns true if the box's screen list changed. */
  sync(): boolean {
    const displays = this.displays();
    const seen = new Set<string>();
    const ids = this.ids(displays);
    displays.forEach((d, index) => {
      const id = ids[index];
      seen.add(id);
      const tv = this.tvs.get(id);
      if (!tv) {
        const created = this.create(id, d, index);
        this.tvs.set(id, created);
        this.o.log("screen added", { id, displayId: d.id, name: displayName(d, index), bounds: d.bounds });
        const back = this.away.get(id);
        if (back) {
          // Back within the grace period: the box never saw it go. Put back what it showed.
          clearTimeout(back.timer);
          this.away.delete(id);
          this.o.log("screen back", { id, showing: Boolean(back.url) });
          created.kiosk = back.kiosk;
          this.applyTouch(created);
          if (back.url) {
            created.url = back.url;
            created.title = back.title;
            this.load(created);
          }
        }
      } else {
        tv.display = d;
        tv.index = index;
        this.place(tv);
      }
    });
    for (const [id, tv] of this.tvs) {
      if (seen.has(id)) continue;
      const entry = JSON.parse(this.reported || "[]").find((s: Screen) => s.id === id) as Screen | undefined;
      this.o.log("screen removed", { id, keptForSeconds: entry ? AWAY_GRACE_MS / 1000 : 0 });
      this.tvs.delete(id); // first: its "closed" handler mustn't open it again
      if (entry) {
        const timer = setTimeout(() => {
          this.away.delete(id);
          this.o.log("screen gone", { id });
          if (this.listChanged()) this.o.changed?.();
        }, AWAY_GRACE_MS);
        this.away.set(id, { screen: entry, url: tv.url, title: tv.title, kiosk: tv.kiosk, timer });
      }
      this.destroy(tv);
    }
    return this.listChanged();
  }

  /** The list differs from what the box was last told (and is now remembered as told). */
  private listChanged(): boolean {
    const now = JSON.stringify(this.list());
    if (now === this.reported) return false;
    this.reported = now;
    return true;
  }

  private create(id: string, display: Display, index: number): Tv {
    const win = new BrowserWindow({
      ...this.bounds(display, index),
      frame: false,
      show: false,
      backgroundColor: "#000000",
      autoHideMenuBar: true,
      skipTaskbar: !this.o.windowed,
      alwaysOnTop: !this.o.windowed,
      title: `Venuebox ${displayName(display, index)}`,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        autoplayPolicy: "no-user-gesture-required",
        spellcheck: false,
        // Its own session per screen: Chromium keeps zoom per site per session, so two
        // screens of different sizes showing the same game would otherwise share one zoom.
        partition: `persist:venuebox-screen-${id}`,
        preload: join(__dirname, "screen-preload.js"),
        // Run the preload in iframes too (games may be framed); the sandbox keeps Node out.
        nodeIntegrationInSubFrames: true,
      },
    });
    const tv: Tv = { id, display, win, state: "off", index, local: true, kiosk: false, seq: 0, video: false, annSeq: 0 };
    const wc = win.webContents;
    wc.setWindowOpenHandler(() => ({ action: "deny" })); // no pop-ups, touch mode or not
    this.applyTouch(tv);
    // Touch mode keeps the screen on the box's pages: no links or scripts leaving the
    // origin the box showed, no downloads. The box's own show/reload (loadURL) aren't checked.
    wc.on("will-navigate", (e) => {
      if (!this.isTouch(tv) || navigationAllowed(tv.url, e.url)) return;
      e.preventDefault();
      this.o.log("touch screen: kept the page from leaving", { screen: id, to: e.url.slice(0, 120) });
    });
    // A kiosk has no devtools (there's no menu or shortcut for them either).
    wc.on("devtools-opened", () => {
      if (this.isTouch(tv)) wc.closeDevTools();
    });
    if (!guarded.has(wc.session)) {
      guarded.add(wc.session); // a replugged screen reuses its session: one handler each
      const session = wc.session;
      session.on("will-download", (e) => {
        // Each screen has its own session: the screen it belongs to now.
        const owner = [...this.tvs.values()].find((t) => !t.win.isDestroyed() && t.win.webContents.session === session);
        if (!owner || this.isTouch(owner)) e.preventDefault();
      });
    }
    // A screen closes only with the app (or when its display goes): not with Alt+F4, the window
    // menu's Close or a page's window.close(). Windowed development allows it, unless locked down.
    win.on("close", (e) => {
      if (this.closing || (this.o.windowed && !this.locked)) return;
      e.preventDefault();
      this.o.log("kept a screen from closing", { screen: id, lockdown: this.locked });
    });
    // Windows is shutting down or signing out: let it.
    win.on("query-session-end", () => (this.closing = true));
    // Ctrl+wheel and the like: put our layout zoom back.
    wc.on("zoom-changed", () => setTimeout(() => this.applyZoom(tv), 0));
    wc.on("dom-ready", () => {
      // A TV nobody touches hides the pointer; a kiosk keeps it for a mouse (touch hides it anyway).
      if (this.isTouch(tv)) void wc.insertCSS(TOUCH_CSS).catch(() => {});
      else void wc.insertCSS(HIDE_CURSOR).catch(() => {});
      this.applyZoom(tv);
      // A page loaded while captions are up: draw them there too, for what's left of the 8 s.
      if (tv.caption) this.drawCaption(tv, tv.caption, CAPTION_FADE_MS - (Date.now() - tv.caption.at));
      // A new page has no announcement bar: draw it again while it's still due.
      if (tv.announcement && (!tv.announcement.until || tv.announcement.until > Date.now())) this.drawAnnouncement(tv, tv.announcement);
    });
    // Zoom is kept per site: set it again for each new document, and when the size changes.
    wc.on("did-navigate", () => this.applyZoom(tv));
    win.on("resize", () => this.applyZoom(tv));
    win.on("enter-full-screen", () => this.applyZoom(tv));
    // Loading = a new document in the main frame. Not did-start-loading: TV pages are SPAs whose
    // history.replaceState right after load fires it again with no did-finish-load after.
    wc.on("did-start-navigation", (details) => {
      if (!details.isMainFrame || details.isSameDocument || !tv.url || tv.local) return;
      // A touch screen's page trying to leave its origin: will-navigate stops it, no "loading".
      if (this.isTouch(tv) && details.url !== tv.url && !navigationAllowed(tv.url, details.url)) return;
      this.setState(tv, "loading");
    });
    wc.on("did-finish-load", () => {
      if (tv.url && !tv.local) {
        this.setState(tv, "playing");
        void this.measure(tv);
      }
    });
    wc.on("did-stop-loading", () => {
      // A failed load already switched to the local error page (tv.local).
      if (tv.url && !tv.local && tv.state === "loading") this.setState(tv, "playing");
    });
    wc.on("did-fail-load", (_e, code, desc, url, isMainFrame) => {
      if (!isMainFrame || code === -3 /* ERR_ABORTED: a newer navigation replaced it */ || !tv.url || tv.local) return;
      this.o.log("page failed to load", { screen: id, url, code, desc });
      this.failed(tv, `${desc} (${code})`);
    });
    wc.on("render-process-gone", (_e, details) => {
      if (details.reason === "clean-exit") return;
      this.o.log("page crashed", { screen: id, reason: details.reason });
      if (tv.url) this.failed(tv, `page crashed (${details.reason})`, 2000);
      else this.render(tv);
    });
    wc.on("unresponsive", () => {
      if (tv.hang) return;
      tv.hang = setTimeout(() => {
        tv.hang = undefined;
        this.o.log("page hung: restarting it", { screen: id });
        wc.forcefullyCrashRenderer();
      }, 15_000);
    });
    wc.on("responsive", () => {
      if (tv.hang) clearTimeout(tv.hang);
      tv.hang = undefined;
    });
    win.once("ready-to-show", () => {
      win.show();
      this.place(tv);
    });
    win.on("closed", () => {
      if (this.tvs.get(id) !== tv) return;
      this.tvs.delete(id);
      if (tv.retry) clearTimeout(tv.retry);
      if (tv.hang) clearTimeout(tv.hang);
      // A page's window.close() closes the window without a "close" event: put the screen back
      // with what it showed (windowed development lets windows go, unless locked down).
      if (this.closing || (this.o.windowed && !this.locked)) return;
      this.o.log("screen window closed by itself: opening it again", { screen: id });
      setTimeout(() => {
        if (this.closing || this.tvs.has(id)) return;
        this.sync();
        const again = this.tvs.get(id);
        if (!again || !tv.url) return;
        again.url = tv.url;
        again.title = tv.title;
        again.kiosk = tv.kiosk;
        this.applyTouch(again);
        this.load(again);
      }, 500);
    });
    this.render(tv);
    return tv;
  }

  private bounds(d: Display, index: number) {
    if (!this.o.windowed) return { ...d.bounds };
    // Dev mode: a small window per screen, tiled on that display.
    const w = Math.round(d.workArea.width * 0.35);
    const h = Math.round((w * 9) / 16);
    return { x: d.workArea.x + 20 + index * 30, y: d.workArea.y + 20 + index * 30, width: w, height: h };
  }

  private place(tv: Tv) {
    if (tv.win.isDestroyed()) return;
    if (this.o.windowed) return;
    tv.win.setFullScreen(false);
    tv.win.setBounds(tv.display.bounds);
    tv.win.setFullScreen(true);
    tv.win.setAlwaysOnTop(true, "screen-saver");
    this.applyZoom(tv);
  }

  // ---------------------------------------------------------------- video player (box 0.28.0)

  /**
   * Box 0.29.0: a remote key from the box with no video playing: that key in the screen's page.
   * Back is Escape, Select is Enter; Play/Rev/Fwd are the media keys. Volume keys normally set
   * the PC's volume (main.ts); only if that can't work does VolumeMute mute the page here.
   */
  pageKey(id: string, key: string): boolean {
    const tv = this.tvs.get(id);
    if (!tv || tv.win.isDestroyed()) return false;
    const wc = tv.win.webContents;
    if (key === "VolumeMute") {
      wc.setAudioMuted(!wc.isAudioMuted());
      return true;
    }
    const map: Record<string, string> = {
      Up: "Up", Down: "Down", Left: "Left", Right: "Right", Select: "Enter", Back: "Escape", Home: "Home",
      Play: "MediaPlayPause", Rev: "MediaPreviousTrack", Fwd: "MediaNextTrack",
    };
    const keyCode = map[key];
    if (!keyCode) return false;
    wc.focus();
    wc.sendInputEvent({ type: "keyDown", keyCode });
    if (keyCode === "Enter") wc.sendInputEvent({ type: "char", keyCode: "\r" });
    wc.sendInputEvent({ type: "keyUp", keyCode });
    return true;
  }

  /** The URL the box last showed on a screen (the page under a video). */
  currentUrl(id: string): string | undefined {
    return this.tvs.get(id)?.url;
  }

  /** Where mpv goes for a screen: its monitor in physical pixels (mpv --geometry). */
  videoRect(id: string): { x: number; y: number; w: number; h: number; fs: boolean; hdr: boolean } | undefined {
    const tv = this.tvs.get(id);
    if (!tv || tv.win.isDestroyed()) return undefined;
    // Windowed development: a window over that screen's window instead of full screen.
    const dip = this.o.windowed ? tv.win.getContentBounds() : tv.display.bounds;
    const px =
      process.platform === "win32"
        ? screen.dipToScreenRect(null, dip)
        : { x: Math.round(dip.x * tv.display.scaleFactor), y: Math.round(dip.y * tv.display.scaleFactor), width: Math.round(dip.width * tv.display.scaleFactor), height: Math.round(dip.height * tv.display.scaleFactor) };
    return { x: px.x, y: px.y, w: px.width, h: px.height, fs: !this.o.windowed, hdr: isHdrColorSpace(tv.display.colorSpace) };
  }

  /** The video player covers this screen (on) or closed (off): step the TV window aside / back. */
  coverForVideo(id: string, on: boolean) {
    const tv = this.tvs.get(id);
    if (!tv || tv.win.isDestroyed()) return;
    tv.video = on;
    // Box 0.48.0: an announcement moves above the player (and back to the page only).
    void this.syncAnnouncementOverlay(tv);
    if (this.o.windowed) return;
    if (on) {
      // mpv is --ontop; ours must not fight it for the top. The page keeps running underneath.
      tv.win.setAlwaysOnTop(false);
    } else {
      tv.win.setAlwaysOnTop(true, "screen-saver");
      tv.win.moveTop();
      tv.win.focus();
    }
  }

  /** Lays pages out at 1920x1080 CSS px, rendered at the panel's own pixels (src/viewport.ts). */
  private applyZoom(tv: Tv) {
    if (tv.win.isDestroyed()) return;
    const b = tv.win.getContentBounds();
    const v = viewportFor(b.width, b.height, tv.display.scaleFactor);
    const changed = v.zoom !== tv.viewport?.zoom || v.px.w !== tv.viewport?.px.w;
    tv.viewport = v;
    tv.win.webContents.setZoomFactor(v.zoom);
    if (changed) this.o.log("screen viewport", { screen: tv.id, css: `${v.css.w}x${v.css.h}`, zoom: v.zoom, dpr: v.dpr, renderedAt: `${v.px.w}x${v.px.h}` });
  }

  /** Reads what the page really sees, to confirm the zoom took (logged when it differs). */
  private async measure(tv: Tv) {
    try {
      const m = (await tv.win.webContents.executeJavaScript("({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio })", false)) as { w: number; h: number; dpr: number };
      tv.measured = { w: m.w, h: m.h, dpr: Math.round(m.dpr * 1000) / 1000 };
      const v = tv.viewport;
      if (v && (Math.abs(m.w - v.css.w) > 2 || Math.abs(m.h - v.css.h) > 2)) {
        this.o.log("page viewport differs from the 1920x1080 layout", { screen: tv.id, expected: `${v.css.w}x${v.css.h}`, page: `${m.w}x${m.h}@${tv.measured.dpr}` });
        this.applyZoom(tv);
      }
    } catch {
      /* page navigated away meanwhile */
    }
  }

  private destroy(tv: Tv) {
    if (tv.retry) clearTimeout(tv.retry);
    if (tv.volumeHide) clearTimeout(tv.volumeHide);
    if (tv.captionTimer) clearTimeout(tv.captionTimer);
    if (tv.announcementTimer) clearTimeout(tv.announcementTimer);
    if (tv.annRaise) clearInterval(tv.annRaise);
    if (tv.annWin && !tv.annWin.isDestroyed()) tv.annWin.destroy();
    if (tv.volumeWin && !tv.volumeWin.isDestroyed()) tv.volumeWin.destroy();
    if (tv.hang) clearTimeout(tv.hang);
    if (!tv.win.isDestroyed()) tv.win.destroy();
  }

  closeAll() {
    this.closing = true;
    for (const a of this.away.values()) clearTimeout(a.timer);
    this.away.clear();
    const all = [...this.tvs.values()];
    this.tvs.clear();
    for (const tv of all) this.destroy(tv);
  }

  // ---------------------------------------------------------------- box commands

  setStatus(status: StatusView | undefined) {
    const same = JSON.stringify(status) === JSON.stringify(this.status);
    this.status = status;
    if (same) return;
    for (const tv of this.tvs.values()) if (!tv.url) this.render(tv);
  }

  setLabels(labels: Record<string, string>) {
    for (const tv of this.tvs.values()) tv.label = labels[tv.id] ?? tv.label;
  }

  show(id: string, url: string, title?: string, kiosk?: { touch?: boolean; cookie?: ScreenCookie }): boolean {
    const tv = this.tvs.get(id);
    const away = this.away.get(id);
    if (!tv && away && checkShowUrl(url).ok) {
      // Its display is away for a moment: show it when it's back.
      Object.assign(away, { url, title, kiosk: kiosk?.touch === true });
      return true;
    }
    if (!tv) return false;
    const check = checkShowUrl(url);
    if (!check.ok) {
      this.o.log("show refused", { screen: id, url: url.slice(0, 120), reason: check.reason });
      this.setState(tv, "error", check.reason);
      return false;
    }
    // data: idle pages can be long: log only their start.
    this.o.log("show", { screen: id, url: url.length > 200 ? `${url.slice(0, 120)}… (${url.length} chars)` : url, title });
    tv.url = url;
    tv.title = title;
    const touch = kiosk?.touch === true;
    if (touch !== tv.kiosk) this.o.log("touch screen (kiosk)", { screen: id, on: touch });
    tv.kiosk = touch;
    this.applyTouch(tv);
    // Box 0.36.0: the screen cookie goes in before the page loads (bg.screen on its first request).
    const seq = ++tv.seq;
    if (kiosk?.cookie && /^https?:/i.test(url)) {
      this.setState(tv, "loading");
      void this.putCookie(tv, kiosk.cookie).then(() => {
        if (tv.seq === seq) this.load(tv);
      });
    } else this.load(tv);
    return true;
  }

  /** Box 0.36.0: a renewed cookie for what a screen shows. Set it; the page isn't reloaded. */
  async setCookie(id: string, cookie: ScreenCookie): Promise<void> {
    const tv = this.tvs.get(id);
    if (tv) await this.putCookie(tv, cookie);
  }

  private async putCookie(tv: Tv, cookie: ScreenCookie): Promise<void> {
    const c = toElectronCookie(cookie);
    if (!c.ok) return void this.o.log("screen cookie refused", { screen: tv.id, reason: c.reason });
    if (tv.win.isDestroyed()) return;
    try {
      await tv.win.webContents.session.cookies.set(c.cookie);
      this.o.log("screen cookie set", { screen: tv.id, ...cookieLog(c.cookie) });
    } catch (err) {
      // The message only: it doesn't carry the value.
      this.o.log("screen cookie not set", { screen: tv.id, ...cookieLog(c.cookie), error: err instanceof Error ? err.message : "failed" });
    }
  }

  /**
   * Box 0.40.0: a caption message (the whole state). Draws the bar over the page (or hands the
   * page the event), and takes it away on clear, on nothing to show, and 8 s after the last one.
   * Never logs the text. Under a full-screen video the bar is hidden by the player.
   */
  caption(id: string, msg: { lines?: unknown; partial?: unknown; clear?: unknown }) {
    const tv = this.tvs.get(id);
    if (!tv) return;
    const frame = captionFrame(msg);
    if (tv.captionTimer) clearTimeout(tv.captionTimer);
    tv.captionTimer = undefined;
    if (isClear(frame)) {
      const had = Boolean(tv.caption);
      tv.caption = undefined;
      this.drawCaption(tv, frame);
      if (had) this.o.log("captions cleared", { screen: id });
      return;
    }
    if (!tv.caption) this.o.log("captions showing", { screen: id });
    tv.caption = frame;
    this.drawCaption(tv, frame);
    tv.captionTimer = setTimeout(() => {
      tv.captionTimer = undefined;
      tv.caption = undefined;
      this.drawCaption(tv, captionFrame({ clear: true }));
      this.o.log("captions faded", { screen: id });
    }, CAPTION_FADE_MS);
  }

  private drawCaption(tv: Tv, frame: CaptionFrame, fadeMs = CAPTION_FADE_MS) {
    if (tv.win.isDestroyed() || fadeMs <= 0) return;
    void tv.win.webContents.executeJavaScript(captionScript(frame, fadeMs)).catch(() => {});
  }

  /**
   * Box 0.47.0: an announcement message (the whole state) for this screen. The bar stays across
   * pages and goes on clear, at `until`, and on off. Never logs the text.
   */
  announcement(id: string, msg: { text?: unknown; position?: unknown; until?: unknown; remaining?: unknown; colors?: unknown; clear?: unknown }) {
    const tv = this.tvs.get(id);
    if (!tv) return;
    const a = cleanAnnouncement(msg);
    if (tv.announcementTimer) clearTimeout(tv.announcementTimer);
    tv.announcementTimer = undefined;
    if (!a) {
      if (tv.announcement) this.o.log("announcement cleared", { screen: id });
      tv.announcement = undefined;
      this.drawAnnouncement(tv, null);
      return;
    }
    if (!tv.announcement) this.o.log("announcement showing", { screen: id });
    tv.announcement = a;
    this.drawAnnouncement(tv, a);
    if (!a.until) return;
    // setTimeout can't wait past ~24.8 days (it fires at once): check again then.
    const wait = a.until - Date.now();
    if (wait > MAX_TIMER_MS) {
      tv.announcementTimer = setTimeout(() => this.announcementTick(tv), MAX_TIMER_MS);
      return;
    }
    tv.announcementTimer = setTimeout(() => {
      tv.announcementTimer = undefined;
      tv.announcement = undefined;
      this.drawAnnouncement(tv, null);
      this.o.log("announcement ended", { screen: id });
    }, a.until - Date.now());
  }

  /** A far-off end time: wait again, or end it now. */
  private announcementTick(tv: Tv) {
    tv.announcementTimer = undefined;
    const a = tv.announcement;
    if (!a) return;
    const wait = a.until - Date.now();
    tv.announcementTimer = setTimeout(() => {
      if (wait > MAX_TIMER_MS) return this.announcementTick(tv);
      tv.announcementTimer = undefined;
      tv.announcement = undefined;
      this.drawAnnouncement(tv, null);
      this.o.log("announcement ended", { screen: tv.id });
    }, Math.max(0, Math.min(wait, MAX_TIMER_MS)));
  }

  private drawAnnouncement(tv: Tv, a: Announcement | null) {
    if (tv.win.isDestroyed()) return;
    void this.syncAnnouncementOverlay(tv);
    // No page showing (our own status, error or black view): nothing; it's drawn when a page loads.
    if (a && !announcementLayers(a, tv.video, !tv.local).page) return;
    // The page's own timer can't wait past ~24.8 days either: beyond that, the app's timer ends it.
    const page = a && a.until - Date.now() > MAX_TIMER_MS ? { ...a, until: 0 } : a;
    void tv.win.webContents.executeJavaScript(announcementScript(page)).catch(() => {});
  }

  /**
   * Box 0.48.0: the bar above a playing video. A window just the bar's size at the top or bottom
   * edge of the screen, drawn by the same script as the page (same look, at the page's zoom), kept
   * above mpv (--ontop), never focusable and ignoring the mouse, so the player and the remote are
   * untouched. Hidden when the video ends (the page has its own copy) or the bar goes.
   */
  private async syncAnnouncementOverlay(tv: Tv) {
    const seq = ++tv.annSeq;
    const a = tv.announcement ?? null;
    const hide = () => {
      if (tv.annRaise) clearInterval(tv.annRaise);
      tv.annRaise = undefined;
      if (tv.annWin && !tv.annWin.isDestroyed() && tv.annWin.isVisible()) tv.annWin.hide();
      this.o.annOverVideo?.(tv.id, 0);
    };
    if (!a || !announcementLayers(a, tv.video, !tv.local).overlay || tv.win.isDestroyed()) return hide();
    const w = this.annOverlayWindow(tv);
    await tv.annReady;
    if (seq !== tv.annSeq || w.isDestroyed()) return;
    const area = this.o.windowed ? tv.win.getContentBounds() : tv.display.bounds;
    const zoom = tv.viewport?.zoom ?? 1;
    w.webContents.setZoomFactor(zoom);
    // The bar's height depends only on the width (it wraps): lay it out at full width, measure, fit.
    const cur = w.getBounds();
    if (cur.width !== area.width || cur.x !== area.x) w.setBounds({ x: area.x, y: area.y, width: area.width, height: Math.max(cur.height, 40) });
    const css = (await w.webContents.executeJavaScript(`${announcementScript(a.until && a.until - Date.now() > MAX_TIMER_MS ? { ...a, until: 0 } : a)};(function(){var e=document.getElementById("bargames-tv-announcement");return e?e.getBoundingClientRect().height:0})()`).catch(() => 0)) as number;
    if (seq !== tv.annSeq || w.isDestroyed()) return;
    if (!css) return hide();
    const h = Math.ceil(css * zoom);
    const bounds = { x: area.x, y: a.bottom ? area.y + area.height - h : area.y, width: area.width, height: h };
    const now = w.getBounds();
    if (now.x !== bounds.x || now.y !== bounds.y || now.width !== bounds.width || now.height !== bounds.height) w.setBounds(bounds);
    const raise = () => {
      if (w.isDestroyed()) return;
      w.setAlwaysOnTop(true, "screen-saver", 2);
      w.moveTop();
    };
    if (!w.isVisible()) w.showInactive();
    raise();
    // mpv goes full screen just after it starts: stay above it.
    if (!tv.annRaise) tv.annRaise = setInterval(raise, 2000);
    this.o.annOverVideo?.(tv.id, a.bottom ? 0 : h / area.height);
  }

  /** mpv raised its window (the picture appeared or resized): the bar goes back above it. */
  raiseOverVideo(id: string) {
    const w = this.tvs.get(id)?.annWin;
    if (!w || w.isDestroyed() || !w.isVisible()) return;
    w.setAlwaysOnTop(true, "screen-saver", 2);
    w.moveTop();
  }

  private annOverlayWindow(tv: Tv): BrowserWindow {
    if (tv.annWin && !tv.annWin.isDestroyed()) return tv.annWin;
    const area = this.o.windowed ? tv.win.getContentBounds() : tv.display.bounds;
    // Not a child of the screen's window: raising it must never bring the page above the video.
    const w = new BrowserWindow({
      x: area.x,
      y: area.y,
      width: area.width,
      height: 40,
      frame: false,
      transparent: true,
      focusable: false,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      show: false,
      hasShadow: false,
      enableLargerThanScreen: true,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    w.setIgnoreMouseEvents(true);
    w.setAlwaysOnTop(true, "screen-saver", 2);
    tv.annWin = w;
    tv.annReady = w.loadFile(join(STATIC, "announce.html")).catch(() => {});
    return w;
  }

  off(id: string) {
    const away = this.away.get(id);
    if (away) away.url = away.title = undefined;
    const tv = this.tvs.get(id);
    if (!tv) return;
    if (tv.caption) this.caption(id, { clear: true });
    if (tv.announcement) this.announcement(id, { clear: true });
    this.o.log("off", { screen: id });
    tv.url = undefined;
    tv.title = undefined;
    tv.seq++;
    this.render(tv);
  }

  reload(id: string) {
    const tv = this.tvs.get(id);
    if (!tv) return;
    if (tv.url) this.load(tv);
    else this.render(tv);
  }

  /**
   * The PC's volume after a remote key: "Volume 40%" with a bar, at the bottom of that screen,
   * for 1.5 s. One window per screen, reused, so holding the button doesn't flicker.
   */
  showVolume(id: string, text: string, level: number, muted: boolean) {
    const tv = this.tvs.get(id);
    if (!tv || tv.win.isDestroyed()) return;
    const call = `window.show && window.show(${JSON.stringify(text)}, ${Number(level) || 0}, ${muted === true})`;
    tv.volumeCall = call;
    // Hidden again once the page has faded it out (a hidden window costs nothing on screen).
    const hideLater = () => {
      if (tv.volumeHide) clearTimeout(tv.volumeHide);
      tv.volumeHide = setTimeout(() => {
        if (tv.volumeWin && !tv.volumeWin.isDestroyed()) tv.volumeWin.hide();
      }, 2000);
    };
    let w = tv.volumeWin;
    if (!w || w.isDestroyed()) {
      w = new BrowserWindow({
        parent: tv.win,
        ...tv.win.getBounds(),
        frame: false,
        transparent: true,
        focusable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        show: false,
        hasShadow: false,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
      });
      w.setIgnoreMouseEvents(true);
      w.setAlwaysOnTop(true, "screen-saver", 1);
      tv.volumeWin = w;
      tv.volumeReady = false;
      const win = w;
      void win.loadFile(join(STATIC, "volume.html")).then(() => {
        if (win.isDestroyed()) return;
        tv.volumeReady = true;
        win.showInactive();
        void win.webContents.executeJavaScript(tv.volumeCall ?? call).catch(() => {});
        hideLater();
      });
    } else if (tv.volumeReady) {
      w.setBounds(tv.win.getBounds());
      if (!w.isVisible()) w.showInactive();
      void w.webContents.executeJavaScript(call).catch(() => {});
    }
    hideLater();
  }

  /** Flashes the screen's name over whatever it shows (which TV is which). */
  identify(id: string, label?: string) {
    const tv = this.tvs.get(id);
    if (!tv || tv.win.isDestroyed()) return;
    const text = label || tv.label || displayName(tv.display, tv.index);
    const overlay = new BrowserWindow({
      parent: tv.win,
      ...tv.win.getBounds(),
      frame: false,
      transparent: true,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      hasShadow: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    overlay.setIgnoreMouseEvents(true);
    overlay.setAlwaysOnTop(true, "screen-saver", 1);
    overlay.once("ready-to-show", () => overlay.showInactive());
    void overlay.loadFile(join(STATIC, "identify.html"), { query: { label: text } });
    setTimeout(() => !overlay.isDestroyed() && overlay.destroy(), 6000);
  }

  /** A JPEG of what the screen shows, base64, ≲200 KB. */
  async preview(id: string): Promise<string> {
    const tv = this.tvs.get(id);
    if (!tv || tv.win.isDestroyed()) throw new Error("no such screen");
    const img = await tv.win.webContents.capturePage();
    if (img.isEmpty()) throw new Error("nothing to capture yet");
    for (const [width, quality] of [
      [960, 70],
      [960, 50],
      [640, 50],
      [480, 40],
    ] as const) {
      const size = img.getSize();
      const scaled = size.width > width ? img.resize({ width, quality: "good" }) : img;
      const b64 = scaled.toJPEG(quality).toString("base64");
      if (b64.length <= MAX_PREVIEW_B64) return b64;
    }
    throw new Error("preview too large");
  }

  /** Every screen's current state (after a reconnect). */
  reportAll() {
    for (const tv of this.tvs.values()) this.report(tv);
  }

  // ---------------------------------------------------------------- internals

  private load(tv: Tv) {
    if (tv.retry) clearTimeout(tv.retry);
    tv.retry = undefined;
    if (!tv.url || tv.win.isDestroyed()) return;
    tv.local = false;
    this.setState(tv, "loading");
    tv.win.webContents.loadURL(tv.url).catch(() => {
      /* reported by did-fail-load */
    });
  }

  private failed(tv: Tv, detail: string, retryMs = RETRY_MS) {
    const url = tv.url;
    this.setState(tv, "error", detail);
    tv.local = true;
    void tv.win.loadFile(join(STATIC, "status.html"), { query: { title: tv.title || "Can't load this page", detail: `${detail}. Retrying…` } });
    if (tv.retry) clearTimeout(tv.retry);
    tv.retry = setTimeout(() => {
      tv.retry = undefined;
      if (tv.url === url) this.load(tv);
    }, retryMs);
  }

  /** Local status page (or black) on a screen that shows nothing from the box. */
  private render(tv: Tv) {
    if (tv.win.isDestroyed()) return;
    if (tv.retry) clearTimeout(tv.retry);
    tv.retry = undefined;
    const s = this.status;
    tv.local = true;
    const query: Record<string, string> = s ? { title: s.title, detail: s.detail ?? "", code: s.code ?? "" } : {};
    void tv.win.loadFile(join(STATIC, "status.html"), { query }).catch(() => {});
    this.setState(tv, "off");
  }

  private setState(tv: Tv, state: StateMsg["status"], detail?: string) {
    const changed = tv.state !== state || tv.detail !== detail;
    tv.state = state;
    tv.detail = detail;
    if (!changed) return;
    this.o.log("state", { screen: tv.id, state, ...(detail ? { detail } : {}) });
    this.report(tv);
  }

  /**
   * The PC's volume as the box shows it in each screen's status detail ("Volume 40%"), when
   * there's nothing else to say there. Sent once the button is let go, not on every repeat.
   */
  setVolumeNote(text: string) {
    if (text === this.volumeNote) return;
    this.volumeNote = text;
    if (this.volumeReport) clearTimeout(this.volumeReport);
    this.volumeReport = setTimeout(() => {
      this.volumeReport = undefined;
      for (const tv of this.tvs.values()) if (!tv.detail) this.report(tv);
    }, 600);
  }

  private report(tv: Tv) {
    const detail = tv.detail ?? this.volumeNote;
    this.o.report({ type: "state", screen: tv.id, showing: tv.url ?? "", status: tv.url ? tv.state : "off", ...(detail ? { detail } : {}) });
  }
}

function displayName(d: Display, index: number): string {
  const label = (d.label || "").trim();
  return (label ? `${label}` : `Screen ${index + 1}`).slice(0, 60);
}
