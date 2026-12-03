# VenueboxDesktopClient

A Venuebox (Bar Games box) display client for Windows, macOS and Linux. Turns a PC or mini PC
into a "child box": every attached screen is a TV on the box, rendering games locally in
Chromium (no encoding on the box, no delay).

Contract: `C:\CodeProjects\GameBroker\docs\NATIVE-CLIENTS.md` and
`GameBroker/apps/broker/src/venuebox/protocol.ts` (mirrored in `src/protocol.ts`).

## Install on a venue PC or laptop

In PowerShell on that machine (no admin needed; no Git or Node needed). Venuebox finds the
box on the venue network by itself (box 0.16.2+). `-Box <address>` sets it by hand, for
networks that block discovery (guest Wi-Fi with client isolation):

```powershell
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072; & ([scriptblock]::Create((irm https://raw.githubusercontent.com/thezigpc/VenueboxDesktopClient/main/scripts/install-venuebox.ps1))) -Box 192.168.1.20 -KeepAwake
```

Without `-Box`, drop that part of the line. It turns on TLS 1.2, downloads the latest installer from Releases, installs it to `C:\VenueboxDesktopClient` (`-InstallDir` to change), checks the
box answers, and starts Venuebox. Each screen then shows a 6-digit code: on the box, open the
TVs page → Venuebox apps and type it. `-KeepAwake` keeps a laptop on with the lid closed
while it's plugged in. With an installer copied over by hand:
`powershell -ExecutionPolicy Bypass -File install-venuebox.ps1 -InstallerPath .\Venuebox-Setup-0.2.0.exe -Box 192.168.1.20`.

**Updates:** from 0.3.0 on, Venuebox checks GitHub Releases at start and every 4 hours,
downloads new versions in the background and asks in its settings window before
installing (the TVs go blank for about 20 seconds while it restarts). "Later" asks again the
next day. Older copies (0.1.x, 0.2.x) update with:

```powershell
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072; & ([scriptblock]::Create((irm https://raw.githubusercontent.com/thezigpc/VenueboxDesktopClient/main/scripts/update-venuebox.ps1)))
```

It keeps the box, the pairing and the settings.

The installer isn't code-signed yet: Windows may show a SmartScreen prompt (More info →
Run anyway) the first time.

## Develop

```sh
npm install
npx install-electron          # Electron 45 downloads its binary on demand
npm test                      # typecheck + BoxClient tests against a fake box
npm run start:windowed        # small windows instead of full-screen TVs
```

Inside VS Code terminals, `ELECTRON_RUN_AS_NODE=1` is often set; unset it before `electron .`.

Flags and environment:
- `--windowed`: small window per screen (development).
- `--box=<address>`: set the box address (`192.168.1.20` → `http://192.168.1.20:7210`).
- `VENUEBOX_DATA_DIR=<dir>`: separate settings/token (test runs).

## How it works

| File | Job |
|---|---|
| `src/box-client.ts` | Pairing (`/pair/start`, poll `/pair/status`), WebSocket `/client`, `hello`/`welcome`, reconnect forever with backoff; 4401/4403 → clear token and pair again; 4409 → retry in 5 min. No Electron imports. |
| `src/discovery.ts` | DNS-SD browse for `_venuebox._tcp.local` (legacy unicast from an ephemeral port per LAN interface; no dependencies). The box is remembered by its TXT `id`: when the saved address stops answering, the client re-browses and follows the same id to its new address, keeping the pairing. |
| `src/video.ts`, `src/mpv-ipc.ts`, `src/video-caps.ts`, `src/video-tracks.ts` | The video player: one mpv per screen while it plays, driven over JSON IPC; every `video` op gets one `video-reply`, `video-state` when it changes by itself (10 s progress while playing). What `hello.video` declares. Tested with a fake mpv (`test/fake-mpv.ts`). |
| `src/screens.ts` | One frameless, full-screen, always-on-top window per display; `show`/`off`/`reload`/`identify`/`preview`; reports `state`; retries failed loads, restarts crashed or hung pages; hotplug. |
| `src/kiosk.ts`, `src/screen-preload.ts`, `static/pin.*` | Kiosks (box 0.36.0): which screens have a touchscreen, the screen cookie for Electron, the lock-down PIN (scrypt, wrong-PIN back-off); the preload sets GameKit's flags, drops input on TVs nobody touches and watches the corner. |
| `src/volume.ts`, `static/volume.*` | The PC's output volume for the remote's volume keys (Windows Core Audio helper, macOS, Linux) and the on-screen level. |
| `src/captions.ts` | Live captions (box 0.40.0): the frame from a `caption` message and the script that dispatches the page event and draws the bar (mirrors the box's own). |
| `src/announcement.ts` | Announcements for chosen screens (box 0.47.0): cleans an `announcement` message and holds the script that draws the bar (the box's own). |
| `src/screen-ids.ts` | Screen ids that survive Windows renumbering monitors (sleep, docks, drivers, Remote Desktop): the primary display is `main`, a built-in panel otherwise `internal`, other monitors `x-` + a hash of their name (`-2`… for identical ones, left to right). |
| `src/store.ts` | `config.json` + `token.dat` (Electron `safeStorage`: DPAPI / Keychain / keyring) in the app's user-data folder. |
| `src/main.ts` | Wires it up: single instance, no display sleep, autoplay, tray, settings window (Ctrl+Alt+Shift+V), start at login (on by default for installed builds). |

Screens with nothing to show display the pairing code / connection status, or black once
connected.

**Video** (box 0.28.0+): the box can hand a screen a video link (the Movies app, from the
venue's Jellyfin). Venuebox plays it with a bundled **mpv**, full screen on that screen's
monitor over the page, streaming straight from the media server; when it ends or stops, mpv
closes and the page is back. `hello.video` declares H.264 always, HEVC/AV1/VP9 and 4K only
with hardware decoding (Chromium's `mediaCapabilities`), and `ranges` `sdr` (plus `hdr10`,
`hlg` when a monitor is in Windows HDR mode). The link carries the server's key: it reaches
mpv only over its IPC pipe, never its command line, logs or messages. mpv is fetched at build
time (`npm run fetch-mpv`, pinned and checksummed in `scripts/fetch-mpv.mjs`, into `vendor/`)
and ships with its licenses; see `THIRD-PARTY-NOTICES.md`. `VENUEBOX_MPV=<path>` overrides it;
on Linux/macOS an mpv on `PATH` is used.

**Tracks and the remote** (box 0.29.0+): `play` can carry the video's audio tracks and
subtitles. Tracks in the stream switch in mpv (`aid`/`sid`), a separate subtitle file loads
with `sub-add` (its link carries the key too: IPC only), and one the stream doesn't have goes
back to the app (`video-remote`), which restarts the stream with it. The player draws an
"Audio & subtitles" menu on the video. At the PC: **A** / **S** open it, ↑↓ Enter pick, Esc
closes it (or stops the video), Space pauses, ←→ seek, **>** / **<** and the media keys ask
for the next / previous episode. The box's remote (TVs page): ↑↓ open and move in the menu,
Select picks (or pauses), ←→ seek 10 s, volume and mute, Home stops. With no video playing,
the remote's keys go into that screen's page (arrows, Enter, Escape, media keys).

**Volume** (0.8.0): the remote's 🔉 🔊 🔇 set the PC's own output volume (the speakers the
venue hears), on any page and during a movie: one volume, mpv stays at 100%. Each press is 4%
(holding the button repeats), volume up unmutes, and the screen shows "Volume 40%" with a bar
for a moment (the movie shows it on its OSD). The box sees the level in the screen's status.
Windows uses Core Audio on the default output device in a hidden PowerShell helper (started on
the first key, about a second); macOS uses `osascript`, Linux `wpctl` or `pactl` (not tried yet).
In the player, mpv's own volume keys (9 0 / * m) change the PC's volume too.

**Live captions** (0.9.0, box 0.40.0+): hello says `captions: true`, and each `caption`
message (the whole state) draws a bar over the bottom of that screen's page: the last 2 lines,
or the last line and the line in progress (dimmer), about 3.3% of the screen width, one line
each. It goes on `clear`, on an empty message, on `off`, and 8 s after the last message, and
comes back if the page reloads within that time. The page always gets the
`bargames:caption` window event; a page with `<html data-bargames-captions="place">` places
captions itself and gets no bar. A movie playing full screen covers the bar. The text is never
logged or stored (`src/captions.ts`).

**Announcements for chosen screens** (0.10.0, box 0.47.0+): hello says `announcements: true`, and
each `announcement` message (the whole state) draws a bar across the top (or bottom) of that
screen's page. It stays when the screen moves to another page and comes back after a reload; it
goes on `clear`, at its `until` time and on `off`. Captions sit directly above a bottom bar. The
text is never logged or written to disk (`src/announcement.ts`).

**Over a video** (0.11.0, box 0.48.0+): hello also says `announcementsOverVideo: true`. While a
movie plays on that screen, the bar is drawn in a small window of its own at the top (or bottom)
edge, above the player: the same script and look as in the page, at the page's zoom. It can't
be focused or clicked, so the player and the remote are untouched, and it goes back above mpv
whenever mpv raises its window. The page keeps its own copy underneath, so when the movie ends
the bar is already there. With a top bar, the player's own messages (volume, tracks) move down
below it. Captions still never go over a video.

**Touch screens and kiosks** (box 0.36.0+). A touchscreen this PC drives (a touchscreen laptop,
an all-in-one) can be a **kiosk**, such as the check-in screen:
- Venuebox reports which screens have a touchscreen (`touch` in `hello`).
- Staff switch **Touch** on for that screen on the box's TVs page, and the box sends its page
  with `touch: true`.
- That screen then takes taps, clicks and the keyboard, and keeps the pointer. It also:
  - stays on the shown page's origin, with no pop-ups, downloads or devtools;
  - turns pinch zoom and swipe navigation off;
  - sets `window.__BARGAMES_SHARED_SCREEN__ = true` before page scripts run (GameKit: kiosk
    games forget the last person).
- Typing uses the Windows touch keyboard. The option "Use the big on-screen keyboard" also sets
  `window.__BARGAMES_KEYBOARD__ = true` (GameKit's `<OnScreenKeyboard />`). Windows hides its
  own keyboard while a physical one is attached, as on a laptop.
- Screens without Touch are TVs nobody touches: pointer and touch input is dropped before the
  page sees it, and the pointer is hidden.
- "Touch mode on every screen" (Settings) makes every screen here a touch screen, for boxes
  before 0.36.
- The flags reach iframes too (`src/screen-preload.ts`).

Every http(s) `show` carries the screen's **cookie**. Venuebox sets it in that screen's
session before loading the page, and again when the box renews it every 6 hours (no reload).
The venue's apps read it with `bg.screen(req)`: that's how Check-in knows it's a kiosk. Its
value is never logged.

A Venuebox screen window never closes by itself, whether from Alt+F4, the window menu or a
page's `window.close()`. One that does go is opened again with its page.

## Wake-on-LAN (box 0.39.0+)

Venuebox tells the box the MAC address of every physical network adapter this PC has had, wired
and Wi-Fi (not virtual ones: Hyper-V, VMware, VirtualBox, VPNs). It remembers them, so an
Ethernet port that's unplugged today still counts. When the PC is offline, the TVs page shows
**Wake**, and the box sends the wake packet to all of those addresses (`src/macs.ts`).

Set the PC up once to wake from the network:
- The wired adapter: Device Manager → Network adapters → the Ethernet adapter → Power Management:
  tick "Allow this device to wake the computer" and "Only allow a magic packet". On Advanced,
  set "Wake on Magic Packet" to Enabled.
- The BIOS/UEFI: turn on Wake-on-LAN (also called "Power on by PCI-E" or "Resume by LAN").
- To wake it from shut down (not only sleep): Control Panel → Power Options → "Choose what the
  power buttons do" → untick "Turn on fast startup".

It works over a network cable. Over Wi-Fi it rarely does.

## Screens that come and go

Each screen's id stays the same when Windows renumbers its monitors (`src/screen-ids.ts`). A
display that goes away, such as a TV switched off or in HDMI standby, stays on the box's list for
45 seconds. If it comes back in that time, it shows what the box sent it, and the box never saw it
go. After that the box hides it (box 0.38.5+), keeps its settings, and brings it back when it
returns.

## Kiosks: locking a PC to Venuebox

In Settings → This computer, type a staff PIN (4 to 8 digits) and tick **Lock this computer to
Venuebox**. Then:
- Venuebox starts at sign-in.
- Its screens can't be closed.
- Settings, updates and Quit need the PIN: the tray menu, Ctrl+Alt+Shift+V and starting
  Venuebox again all ask for it.
- **Staff way out:** hold the **top-left corner** of any screen for 3 seconds (finger or
  mouse), or press Ctrl+Alt+Shift+V, then type the PIN. Settings stay open until the window
  closes (after 10 minutes at most), then it's locked again. Five wrong PINs make the pad wait
  a minute, then longer.
- An update waits for staff (the settings window shows it) or installs when Venuebox quits.

Lock-down keeps people inside Venuebox's screens. Windows itself (the Windows key, Alt+Tab,
Ctrl+Alt+Del, swipes from the screen edge) needs Windows' own kiosk settings. Venuebox doesn't
change Windows. Set it up yourself, signed in as an administrator:

1. **A separate Windows account for the kiosk** (a local standard user, say `kiosk`). Sign
   in as it once, install Venuebox there with the install command above, pair it, and turn on
   lock-down. The pairing and settings belong to that account.
2. **Sign it in automatically** after a power cut: Sysinternals Autologon
   (`autologon.exe kiosk <computer name> <password>`), or `netplwiz` on editions that offer it.
3. **Edge swipes off** (touchscreens): `gpedit.msc` → Computer Configuration → Administrative
   Templates → Windows Components → Edge UI → "Allow edge swipe" → Disabled (Pro and above).
4. **Venuebox as the only shell** (Windows Enterprise, Education or IoT Enterprise: Shell
   Launcher). Windows' "Set up a kiosk" (Assigned Access) in Settings takes only Store apps,
   so it can't run Venuebox. Shell Launcher can. In an administrator PowerShell:

   ```powershell
   Enable-WindowsOptionalFeature -Online -FeatureName Client-EmbeddedShellLauncher -All
   # Restart Windows, then:
   $sl  = [wmiclass]"\\localhost\root\standardcimv2\embedded:WESL_UserSetting"
   $sid = (New-Object System.Security.Principal.NTAccount("kiosk")).Translate([System.Security.Principal.SecurityIdentifier]).Value
   $sl.SetDefaultShell("explorer.exe", 0)                                        # everyone else: the normal desktop
   $sl.SetCustomShell($sid, "C:\VenueboxDesktopClient\Venuebox.exe", $null, $null, 0)  # kiosk: Venuebox (0 = restart it if it exits)
   $sl.SetEnabled($true)
   ```

   Undo: `$sl.RemoveCustomShell($sid)`, or `$sl.SetEnabled($false)` for everyone. There's no
   taskbar or tray in that session: use the corner or Ctrl+Alt+Shift+V. To reach Windows,
   press Ctrl+Alt+Del and sign out, then sign in as an administrator. Test it on a spare PC
   or account first.

## Build installers

Release: bump `version` in package.json, `npm run dist:win`, then
`gh release create vX.Y.Z release/Venuebox-Setup-X.Y.Z.exe release/Venuebox-Setup-X.Y.Z.exe.blockmap release/latest.yml`
(`latest.yml` is what installed copies check). `npm run dist:win` (NSIS), `npm run dist:linux` (AppImage + deb), `npm run dist:mac` (needs
macOS). No app icon or code signing yet.
