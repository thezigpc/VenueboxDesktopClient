// The PC's own output volume (the speakers the venue hears), for the remote's volume keys.
// One volume for everything: pages and the video player (mpv stays at 100%).
// Windows: Core Audio (IAudioEndpointVolume on the default output) in one long-lived, hidden
// PowerShell process, so each step is a line on its stdin, not a new process.
// macOS: osascript. Linux: wpctl (PipeWire), else pactl (PulseAudio). No Electron imports.

import { execFile, spawn, type ChildProcess } from "node:child_process";

/** One press of VolumeUp/VolumeDown (the box sends repeats while the button is held). */
export const VOLUME_STEP = 4;

export interface VolumeLevel {
  /** 0–100. */
  level: number;
  muted: boolean;
}

export type VolumeKey = "VolumeUp" | "VolumeDown" | "VolumeMute";

export function isVolumeKey(key: string): key is VolumeKey {
  return key === "VolumeUp" || key === "VolumeDown" || key === "VolumeMute";
}

/** What to show and report: "Volume 40%" or "Muted". */
export function volumeText(v: VolumeLevel): string {
  return v.muted ? "Muted" : `Volume ${v.level}%`;
}

/** The new level for a step: clamped to 0–100, snapped to the step so repeats land on round numbers. */
export function stepLevel(level: number, dir: 1 | -1, step = VOLUME_STEP): number {
  const snapped = dir > 0 ? Math.floor(level / step) * step + step : Math.ceil(level / step) * step - step;
  return Math.max(0, Math.min(100, snapped));
}

/** Parses a reply line from the Windows helper: "40 0" (level, muted). */
export function parseReply(line: string): VolumeLevel | undefined {
  const m = /^(\d{1,3}) ([01])$/.exec(line.trim());
  return m ? { level: Math.min(100, Number(m[1])), muted: m[2] === "1" } : undefined;
}

/** Parses `wpctl get-volume`: "Volume: 0.40" or "Volume: 0.40 [MUTED]". */
export function parseWpctl(out: string): VolumeLevel | undefined {
  const m = /Volume:\s*([\d.]+)(\s*\[MUTED\])?/.exec(out);
  return m ? { level: Math.min(100, Math.round(Number(m[1]) * 100)), muted: Boolean(m[2]) } : undefined;
}

// Windows: the step and the mute toggle happen in the helper (one round trip per key). Volume up
// or down also unmutes, like the keyboard's volume keys.
const WIN_HELPER = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
[ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioEndpointVolume {
  int RegisterControlChangeNotify(IntPtr p);
  int UnregisterControlChangeNotify(IntPtr p);
  int GetChannelCount(out uint c);
  int SetMasterVolumeLevel(float l, ref Guid g);
  int SetMasterVolumeLevelScalar(float l, ref Guid g);
  int GetMasterVolumeLevel(out float l);
  int GetMasterVolumeLevelScalar(out float l);
  int SetChannelVolumeLevel(uint c, float l, ref Guid g);
  int SetChannelVolumeLevelScalar(uint c, float l, ref Guid g);
  int GetChannelVolumeLevel(uint c, out float l);
  int GetChannelVolumeLevelScalar(uint c, out float l);
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool m, ref Guid g);
  int GetMute([MarshalAs(UnmanagedType.Bool)] out bool m);
}
[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDevice {
  int Activate(ref Guid id, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o);
}
[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDeviceEnumerator {
  int EnumAudioEndpoints(int flow, int state, out IntPtr d);
  int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice d);
}
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
public class VbMMDeviceEnumerator {}
public static class VbVolume {
  static IAudioEndpointVolume Endpoint() {
    var en = (IMMDeviceEnumerator)new VbMMDeviceEnumerator();
    IMMDevice dev;
    Marshal.ThrowExceptionForHR(en.GetDefaultAudioEndpoint(0, 1, out dev));
    var iid = typeof(IAudioEndpointVolume).GUID;
    object o;
    Marshal.ThrowExceptionForHR(dev.Activate(ref iid, 23, IntPtr.Zero, out o));
    return (IAudioEndpointVolume)o;
  }
  public static string Run(string cmd, int arg) {
    var v = Endpoint();
    var g = Guid.Empty;
    float l; bool m;
    v.GetMasterVolumeLevelScalar(out l);
    v.GetMute(out m);
    if (cmd == "set") {
      v.SetMasterVolumeLevelScalar(Math.Max(0, Math.Min(100, arg)) / 100f, ref g);
      if (m) v.SetMute(false, ref g);
    } else if (cmd == "mute") {
      v.SetMute(!m, ref g);
    }
    v.GetMasterVolumeLevelScalar(out l);
    v.GetMute(out m);
    return ((int)Math.Round(l * 100)) + " " + (m ? "1" : "0");
  }
}
'@
[Console]::Out.WriteLine('ready')
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $p = $line.Trim().Split(' ')
  try { [Console]::Out.WriteLine([VbVolume]::Run($p[0], [int]((($p + '0'))[1]))) }
  catch { [Console]::Out.WriteLine('err ' + ($_.Exception.Message -replace '\s+', ' ')) }
}
`;

const TIMEOUT_MS = 8000;

/** The PC's output volume. Every method resolves undefined if this computer can't do it. */
export class SystemVolume {
  private proc?: ChildProcess;
  private ready?: Promise<boolean>;
  private buf = "";
  private waiting: ((line: string) => void)[] = [];
  private broken = false;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly log: (msg: string, extra?: Record<string, unknown>) => void = () => {}) {}

  /** A remote key: one step up or down, or mute on/off. Keys run one at a time, in order. */
  key(key: VolumeKey): Promise<VolumeLevel | undefined> {
    const run = this.queue.then(() => this.apply(key)).catch((e) => {
      this.log("volume: failed", { key, error: String(e?.message ?? e) });
      return undefined;
    });
    this.queue = run;
    return run;
  }

  private async apply(key: VolumeKey): Promise<VolumeLevel | undefined> {
    const now = await this.get();
    if (!now) return undefined;
    if (key === "VolumeMute") return this.set(now, undefined, !now.muted);
    return this.set(now, stepLevel(now.level, key === "VolumeUp" ? 1 : -1), false);
  }

  /** The level now. */
  async get(): Promise<VolumeLevel | undefined> {
    switch (process.platform) {
      case "win32":
        return parseReply(await this.win("get"));
      case "darwin": {
        const out = await run("osascript", ["-e", "set s to get volume settings", "-e", 'return ((output volume of s) as text) & " " & ((output muted of s) as text)']);
        const m = /^(\d+) (true|false)/.exec(out.trim());
        return m ? { level: Number(m[1]), muted: m[2] === "true" } : undefined;
      }
      case "linux":
        return this.linuxGet();
      default:
        return undefined;
    }
  }

  /** Sets the level (undefined: leave it) and mute. */
  private async set(now: VolumeLevel, level: number | undefined, muted: boolean): Promise<VolumeLevel | undefined> {
    switch (process.platform) {
      case "win32":
        // The helper unmutes on "set" and toggles on "mute".
        return parseReply(await this.win(level === undefined ? "mute" : `set ${level}`));
      case "darwin":
        if (level !== undefined) await run("osascript", ["-e", `set volume output volume ${level}`]);
        await run("osascript", ["-e", `set volume output muted ${muted}`]);
        return this.get();
      case "linux":
        if (await has("wpctl")) {
          if (level !== undefined) await run("wpctl", ["set-volume", "@DEFAULT_AUDIO_SINK@", `${level}%`]);
          if (muted !== now.muted) await run("wpctl", ["set-mute", "@DEFAULT_AUDIO_SINK@", muted ? "1" : "0"]);
        } else {
          if (level !== undefined) await run("pactl", ["set-sink-volume", "@DEFAULT_SINK@", `${level}%`]);
          if (muted !== now.muted) await run("pactl", ["set-sink-mute", "@DEFAULT_SINK@", muted ? "1" : "0"]);
        }
        return this.get();
      default:
        return undefined;
    }
  }

  private async linuxGet(): Promise<VolumeLevel | undefined> {
    if (await has("wpctl")) return parseWpctl(await run("wpctl", ["get-volume", "@DEFAULT_AUDIO_SINK@"]));
    const vol = /(\d+)%/.exec(await run("pactl", ["get-sink-volume", "@DEFAULT_SINK@"]));
    const mute = /yes/i.test(await run("pactl", ["get-sink-mute", "@DEFAULT_SINK@"]));
    return vol ? { level: Math.min(100, Number(vol[1])), muted: mute } : undefined;
  }

  // ---------------------------------------------------------------- the Windows helper

  private async win(cmd: string): Promise<string> {
    if (this.broken) return "";
    if (!(await this.start())) return "";
    const line = await new Promise<string>((resolve) => {
      const timer = setTimeout(() => {
        this.log("volume: helper didn't answer, restarting it");
        this.stop();
        resolve("");
      }, TIMEOUT_MS);
      this.waiting.push((l) => {
        clearTimeout(timer);
        resolve(l);
      });
      this.proc?.stdin?.write(cmd + "\n");
    });
    if (line.startsWith("err ")) this.log("volume: Windows said", { error: line.slice(4, 300) });
    return line;
  }

  private start(): Promise<boolean> {
    if (this.ready) return this.ready;
    this.ready = new Promise<boolean>((resolve) => {
      const script = Buffer.from(WIN_HELPER, "utf16le").toString("base64");
      const proc = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", script], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      this.proc = proc;
      let started = false;
      const timer = setTimeout(() => {
        if (started) return;
        this.log("volume: helper didn't start");
        this.stop();
        resolve(false);
      }, 20_000);
      proc.stdout.setEncoding("utf8");
      proc.stdout.on("data", (chunk: string) => {
        this.buf += chunk;
        let i;
        while ((i = this.buf.indexOf("\n")) >= 0) {
          const line = this.buf.slice(0, i).trim();
          this.buf = this.buf.slice(i + 1);
          if (!started) {
            if (line === "ready") {
              started = true;
              clearTimeout(timer);
              resolve(true);
            }
            continue;
          }
          this.waiting.shift()?.(line);
        }
      });
      let errText = "";
      proc.stderr.setEncoding("utf8");
      proc.stderr.on("data", (c: string) => (errText = (errText + c).slice(-500)));
      proc.on("error", (e) => {
        this.log("volume: can't start PowerShell", { error: e.message });
        this.broken = true;
        clearTimeout(timer);
        resolve(false);
      });
      proc.on("exit", (code) => {
        if (this.proc !== proc) return;
        this.log("volume: helper exited", { code, error: errText.replace(/\s+/g, " ").trim().slice(0, 300) || undefined });
        if (!started) this.broken = true; // it can't compile or run here: don't keep trying
        this.stop();
        clearTimeout(timer);
        resolve(false);
      });
    });
    return this.ready;
  }

  /** Ends the helper (it starts again on the next key). */
  stop() {
    const p = this.proc;
    this.proc = undefined;
    this.ready = undefined;
    this.buf = "";
    for (const w of this.waiting.splice(0)) w("");
    if (p && p.exitCode === null) p.kill();
  }
}

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: TIMEOUT_MS, windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
  });
}

const found = new Map<string, Promise<boolean>>();
function has(cmd: string): Promise<boolean> {
  if (!found.has(cmd)) found.set(cmd, run("sh", ["-c", `command -v ${cmd}`]).then(() => true, () => false));
  return found.get(cmd)!;
}
