// Venuebox client protocol v1, mirrored from the box:
// C:\CodeProjects\GameBroker\apps\broker\src\venuebox\protocol.ts (the source of truth).
// Don't change shapes here without changing them there first (docs/NATIVE-CLIENTS.md).
//
// HTTP (pairing), on http://<box LAN address>:7210:
//   POST /pair/start   { name, platform, model?, appVersion?, screens: Screen[] }
//                      → { pairingId, code, expiresAt, pollMs }
//   GET  /pair/status?id=<pairingId>
//                      → { status: "pending" } | { status: "approved", deviceId, token, wsPath }
//                        (the token is handed out once) | 404 { status: "expired" }
//   GET  /health       → { ok, box, protocol }
// WebSocket /client: JSON messages; the client's first message is "hello".

export const CLIENT_PROTOCOL = 1;
export const DEFAULT_PORT = 7210;

export interface Screen {
  /** Stable per device (the OS display id); 1-64 chars of [\w.:-]. */
  id: string;
  name: string;
  w: number;
  h: number;
  hz?: number;
  /** Box 0.36.0: this monitor has a touchscreen (staff still switch Touch on, on the TVs page). */
  touch?: boolean;
}

export type Delivery = "native-url" | "hls";

/**
 * Box 0.28.0: what the client's video player plays, lower-case Jellyfin names: containers
 * "mp4" "mkv" "mov" "webm" "ts" "hls"; video "h264" "hevc" "av1" "vp9"; audio "aac" "mp3"
 * "ac3" "eac3" "dts" "truehd" "opus" "flac". Apps pick direct play or a transcode from it.
 */
export interface VideoCaps {
  containers: string[];
  video: string[];
  audio: string[];
  /** Tallest picture it plays (2160 for 4K). */
  maxHeight?: number;
  /** It can jump to a position (and start part-way). */
  seek: boolean;
  /** Surround audio passed through to the TV/receiver. */
  passthrough?: string[];
  /**
   * Box 0.28.1: picture ranges the device shows correctly, end to end (decoder, display mode
   * and panel): "sdr" "hdr10" "hdr10plus" "hlg" "dovi". Absent: apps guess (SDR to be safe).
   */
  ranges?: string[];
  /** Box 0.29.0: it takes play's `tracks` and the "audio" / "subtitle" ops. */
  tracks?: boolean;
}

/** Box 0.29.0: an audio track or subtitle of the video. A subtitle `url` carries the key: never log it. */
export interface Track {
  id: string;
  label: string;
  language?: string;
  /** In the stream: 0-based among tracks of its kind, container order. Absent: not in this stream. */
  index?: number;
  url?: string;
  format?: string;
  forced?: boolean;
  default?: boolean;
}
export interface Tracks {
  audio?: Track[];
  subtitles?: Track[];
  audioId?: string;
  subtitleId?: string | null;
}
/** Box 0.29.0: asked on the device (its keys or menu) that the player can't do itself: the app does it. */
export type RemoteAsk = "next" | "previous" | { audio: string } | { subtitle: string | null };
/** Box 0.29.0: the remote keys a client may declare in hello.keys. */
export const REMOTE_KEYS = ["Up", "Down", "Left", "Right", "Select", "Back", "Home", "Play", "Rev", "Fwd", "VolumeUp", "VolumeDown", "VolumeMute"] as const;

// ---------------------------------------------------------------- client → box

export interface HelloMsg {
  type: "hello";
  v: number;
  token: string;
  platform: string;
  model?: string;
  appVersion?: string;
  screens: Screen[];
  deliveries: Delivery[];
  /** Box 0.28.0: present when the client plays video links itself. */
  video?: VideoCaps;
  /** Box 0.29.0: remote keys it takes as "key" messages (from REMOTE_KEYS). */
  keys?: string[];
  /** Box 0.39.0: Wake-on-LAN. Physical adapters' MACs, "aa:bb:cc:dd:ee:ff", at most 8 ([] clears them). */
  wake?: { macs: string[] };
  /** Box 0.40.0: this client draws live captions ("caption" messages). */
  captions?: boolean;
  /** Box 0.47.0: this client draws announcements aimed at its screens. */
  announcements?: boolean;
  /** Box 0.48.0: it draws those announcements over a video it plays, too. */
  announcementsOverVideo?: boolean;
}
export interface ScreensMsg {
  type: "screens";
  screens: Screen[];
}
export interface StateMsg {
  type: "state";
  screen: string;
  showing: string;
  status: "playing" | "loading" | "error" | "off";
  detail?: string;
}
export interface PreviewMsg {
  type: "preview";
  requestId: string;
  screen: string;
  jpeg?: string;
  error?: string;
}
/** Box 0.28.0: the answer to a "video" message, same requestId. Never put the link in `message`. */
export interface VideoReplyMsg {
  type: "video-reply";
  requestId: string;
  ok: boolean;
  /** unsupported | not-allowed | error */
  reason?: "unsupported" | "not-allowed" | "error";
  message?: string;
  /** With op "status" (and allowed with any op): the player's state now. */
  state?: VideoState;
  position?: number;
  duration?: number;
  /** Box 0.29.0: the track ids on now (subtitle null: off). */
  audio?: string;
  subtitle?: string | null;
}
export type VideoState = "loading" | "playing" | "paused" | "stopped" | "error";
/** Box 0.28.0: the player changed by itself (started, ended, failed, keyboard/remote). */
export interface VideoStateMsg {
  type: "video-state";
  screen: string;
  state: VideoState;
  position?: number;
  duration?: number;
  message?: string;
  /** Box 0.29.0: the track ids on now (subtitle null: off). */
  audio?: string;
  subtitle?: string | null;
}
/** Box 0.29.0: someone asked on the device for something only the app can do (next episode, a track not in this stream). */
export interface VideoRemoteMsg {
  type: "video-remote";
  screen: string;
  action: RemoteAsk;
}
export type ClientMsg = HelloMsg | ScreensMsg | StateMsg | PreviewMsg | VideoReplyMsg | VideoStateMsg | VideoRemoteMsg;

// ---------------------------------------------------------------- box → client

export interface WelcomeMsg {
  type: "welcome";
  v: number;
  deviceId: string;
  name: string;
  screens: { id: string; label: string }[];
}
export interface ShowMsg {
  type: "show";
  screen: string;
  url: string;
  kind: Delivery;
  title?: string;
  /**
   * Box 0.36.0: staff switched Touch on for this screen: it's a kiosk people tap. Let input
   * through and keep it on the shown page's origin. Absent/false: a TV nobody touches.
   */
  touch?: boolean;
  /** Box 0.36.0: set it for `cookie.url` before loading `url`. Never log its value. */
  cookie?: ScreenCookie;
}

/** Box 0.36.0: the screen cookie (bg.screen in the venue's apps). `expires`: Unix seconds. */
export interface ScreenCookie {
  url: string;
  name: string;
  value: string;
  path: string;
  httpOnly: boolean;
  secure: boolean;
  sameSite: "Lax";
  expires: number;
}
/**
 * Box 0.28.0: play a video link full screen over the page (play), or control it. `url` and
 * `poster` carry the media server's key: never log them, store them or report them.
 */
export type VideoMsg =
  | { type: "video"; screen: string; requestId: string; op: "play"; url: string; title: string; mime?: string; poster?: string; startAt?: number; tracks?: Tracks }
  | { type: "video"; screen: string; requestId: string; op: "pause" | "resume" | "stop" | "status" }
  | { type: "video"; screen: string; requestId: string; op: "audio"; id: string }
  | { type: "video"; screen: string; requestId: string; op: "subtitle"; id: string | null }
  | { type: "video"; screen: string; requestId: string; op: "seek"; position: number };
export type BoxMsg =
  | WelcomeMsg
  | ShowMsg
  | VideoMsg
  | { type: "key"; screen: string; key: string }
  /** Box 0.36.0: a fresh cookie for what's showing (every 6 h): set it, don't reload. */
  | { type: "cookie"; screen: string; cookie: ScreenCookie }
  /** Box 0.40.0: live captions for a screen; the whole state each time. Never log or store the text. */
  | { type: "caption"; screen: string; lines: string[]; partial?: string; clear?: boolean }
  /** Box 0.47.0: an announcement staff aimed at this screen; the whole state each time. Never log the text. */
  | { type: "announcement"; screen: string; text?: string; position?: "top" | "bottom"; until?: string; remaining?: number; colors?: { background?: string; text?: string }; clear?: boolean }
  | { type: "off"; screen: string }
  | { type: "reload"; screen: string }
  | { type: "identify"; screen: string; label: string }
  | { type: "preview"; screen: string; requestId: string }
  | { type: "error"; code: "bad-hello" | "bad-token" | "revoked" | "version"; message: string };

export interface PairStartReply {
  pairingId: string;
  code: string;
  expiresAt: string;
  pollMs: number;
}
export type PairStatusReply = { status: "pending" } | { status: "approved"; deviceId: string; token: string; wsPath: string } | { status: "expired" };

export const CLOSE = { badToken: 4401, revoked: 4403, protocol: 4400, replaced: 4409 } as const;
