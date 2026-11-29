const api = window.venuebox;
const $ = (id) => document.getElementById(id);
let typed = false;

function msg(el, text, kind) {
  el.textContent = text || "";
  el.className = `msg${kind ? ` ${kind}` : ""}`;
}

function render(s) {
  $("ver").textContent = `v${s.version}`;
  const st = s.status;
  const dot = $("dot");
  const map = {
    "no-box": ["", "No box set", "Type the box address below."],
    unreachable: ["bad", "Can't reach the box", `${st.box || ""}: ${st.error || ""}`],
    pairing: ["wait", "Waiting for pairing", st.box],
    connecting: ["wait", "Connecting…", st.error ? `${st.box}: ${st.error}` : st.box],
    connected: ["ok", `Connected as “${st.name}”`, st.box],
    replaced: ["bad", "Paired elsewhere", "Another copy of this app is using this pairing. Retrying in a few minutes."],
  };
  const [cls, text, detail] = map[st.phase] || ["", st.phase, ""];
  dot.className = `dot ${cls}`;
  $("statusText").textContent = text;
  msg($("statusDetail"), detail);
  $("pairBox").hidden = st.phase !== "pairing";
  if (st.phase === "pairing") $("code").textContent = `${st.code.slice(0, 3)} ${st.code.slice(3)}`;

  if (!typed) {
    $("box").value = s.config.box || "";
    $("name").value = s.config.name || "";
  }
  $("name").placeholder = s.defaultName;
  $("login").checked = s.startAtLogin;
  $("touch").checked = Boolean(s.touchMode);
  $("bigKeyboard").checked = Boolean(s.bigKeyboard);
  $("bigKeyboard").disabled = !s.touchMode;
  $("unpair").disabled = !s.paired;
  $("lockdown").checked = Boolean(s.lockdown);
  $("login").disabled = Boolean(s.lockdown);
  // Not locked down: type a PIN, then tick the box. Locked down: change it here.
  $("savePin").hidden = !s.lockdown;
  $("pin").placeholder = s.lockdown ? "New PIN (4 to 8 digits)" : s.hasPin ? "Staff PIN (empty: keep the saved one)" : "Staff PIN (4 to 8 digits), then tick the box";

  const u = s.update || { phase: "dev" };
  const when = (iso) => (iso ? new Date(iso).toLocaleString() : "");
  const updText = {
    dev: "Development copy: no automatic updates.",
    idle: "Checks for updates automatically.",
    checking: "Checking…",
    current: `Up to date (checked ${when(u.checkedAt)}).`,
    downloading: `Downloading ${u.version}… ${u.percent || 0}%`,
    ready: `Version ${u.version} is ready to install.`,
    error: `Couldn't check for updates: ${u.error} (${when(u.checkedAt)}).`,
  };
  $("updStatus").textContent = updText[u.phase] || u.phase;
  $("updCheck").disabled = ["dev", "checking", "downloading", "ready"].includes(u.phase);
  $("updBanner").hidden = u.phase !== "ready";
  if (u.phase === "ready") {
    $("updTitle").textContent = `Venuebox ${u.version} is ready (you have ${s.version}).`;
    $("updNotes").textContent = u.notes || "";
  }

  const boxes = $("found");
  boxes.textContent = "";
  for (const b of s.found || []) {
    const row = document.createElement("div");
    row.className = "screen";
    const left = document.createElement("div");
    const name = document.createElement("div");
    name.textContent = b.name + (b.current ? " (this computer's box)" : "");
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = b.url ? b.url.replace(/^http:\/\//, "") : `${b.addresses.join(", ")}: not answering`;
    left.append(name, meta);
    const btn = document.createElement("button");
    btn.textContent = b.current ? "In use" : "Use";
    btn.disabled = b.current || !b.url;
    btn.onclick = async () => {
      const r = await api.chooseBox(b.id);
      msg($("foundMsg"), r.ok ? `Using ${b.name}.` : r.error, r.ok ? "ok" : "bad");
    };
    row.append(left, btn);
    boxes.append(row);
  }
  if (!(s.found || []).length) {
    const none = document.createElement("div");
    none.className = "msg";
    none.textContent = s.searching ? "Searching…" : "None found. Networks that keep devices apart (guest Wi-Fi) hide the box: type its address below.";
    boxes.append(none);
  }
  $("search").disabled = s.searching;

  const list = $("screens");
  list.textContent = "";
  for (const sc of s.screens) {
    const row = document.createElement("div");
    row.className = "screen";
    const left = document.createElement("div");
    const name = document.createElement("div");
    name.textContent = sc.label || sc.name;
    const meta = document.createElement("div");
    meta.className = "meta";
    const what = sc.showing ? `${sc.state}: ${sc.title || sc.showing}` : "nothing showing";
    const touch = sc.kiosk ? " · touch screen (kiosk)" : sc.touch ? " · has a touchscreen" : "";
    meta.textContent = `${sc.w}×${sc.h}${sc.hz ? ` @${sc.hz} Hz` : ""}${touch} · ${what}${sc.detail ? ` (${sc.detail})` : ""}`;
    meta.title = sc.showing || "";
    left.append(name, meta);
    if (sc.viewport) {
      // Pages lay out at 1920x1080 CSS px and render at the panel's pixels.
      const v = sc.viewport;
      const vp = document.createElement("div");
      vp.className = "meta";
      const m = sc.measured;
      const off = m && (Math.abs(m.w - v.css.w) > 2 || Math.abs(m.h - v.css.h) > 2);
      vp.textContent = `Pages ${v.css.w}×${v.css.h}, drawn at ${v.px.w}×${v.px.h} (${v.dpr}×)` + (off ? ` · last page saw ${m.w}×${m.h}` : "");
      left.append(vp);
    }
    const btn = document.createElement("button");
    btn.textContent = "Identify";
    btn.onclick = () => api.identify(sc.id);
    row.append(left, btn);
    list.append(row);
  }
}

$("updCheck").onclick = async () => render(await api.checkUpdate());
$("updInstall").onclick = () => {
  $("updInstall").disabled = true;
  $("updInstall").textContent = "Restarting…";
  api.installUpdate();
};
$("updLater").onclick = () => api.updateLater();

$("search").onclick = async () => {
  msg($("foundMsg"), "");
  render(await api.discover());
};
$("box").addEventListener("input", () => (typed = true));
$("name").addEventListener("input", () => (typed = true));

$("test").onclick = async () => {
  msg($("boxMsg"), "Testing…");
  const r = await api.testBox($("box").value);
  msg($("boxMsg"), r.ok ? `Found “${r.box}” at ${r.url}` : r.error, r.ok ? "ok" : "bad");
};
$("save").onclick = async () => {
  const r = await api.setBox($("box").value);
  typed = false;
  msg($("boxMsg"), r.ok ? "Saved." : r.error, r.ok ? "ok" : "bad");
};
$("saveName").onclick = async () => {
  await api.setName($("name").value);
  typed = false;
  msg($("nameMsg"), "Saved. Staff can also rename it on the box.", "ok");
};
$("login").onchange = (e) => api.setStartAtLogin(e.target.checked);
$("touch").onchange = (e) => api.setTouchMode(e.target.checked);
$("bigKeyboard").onchange = (e) => api.setTouchMode($("touch").checked, e.target.checked);
$("lockdown").onchange = async (e) => {
  const on = e.target.checked;
  const pin = $("pin").value.trim();
  const r = await api.setLockdown(on, on ? pin : undefined);
  if (r.ok) $("pin").value = "";
  msg($("lockMsg"), r.ok ? (on ? "Locked down. Close this window to lock it." : "Lock-down is off.") : r.error, r.ok ? "ok" : "bad");
  render(await api.state());
};
$("savePin").onclick = async () => {
  const pin = $("pin").value.trim();
  if (!/^\d{4,8}$/.test(pin)) return msg($("lockMsg"), "The PIN is 4 to 8 digits.", "bad");
  const r = await api.setLockdown(true, pin);
  if (r.ok) $("pin").value = "";
  msg($("lockMsg"), r.ok ? "PIN changed." : r.error, r.ok ? "ok" : "bad");
};
$("unpair").onclick = async () => {
  if (!confirm("Unpair this computer? Its screens show a new pairing code, and staff must remove the old entry on the box.")) return;
  await api.unpair();
};
$("quit").onclick = () => {
  if (confirm("Quit Venuebox? The TVs on this computer go blank until it starts again.")) api.quit();
};

api.onState(render);
api.state().then(render);
