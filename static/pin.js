const api = window.venueboxPin;
const $ = (id) => document.getElementById(id);
let pin = "";
let busy = false;

function show() {
  $("dots").textContent = "•".repeat(pin.length);
  $("enter").disabled = pin.length < 4 || busy;
}

function say(text, bad) {
  $("msg").textContent = text;
  $("msg").className = bad ? "msg bad" : "msg";
}

function digit(d) {
  if (busy || pin.length >= 8) return;
  pin += d;
  show();
}

async function enter() {
  if (busy || pin.length < 4) return;
  busy = true;
  show();
  const r = await api.submit(pin);
  pin = "";
  busy = false;
  if (r.ok) return; // the app closes this window and opens settings
  if (r.waitMs > 0) {
    say(`Too many wrong PINs. Try again in ${Math.ceil(r.waitMs / 60000)} min.`, true);
    busy = true;
    setTimeout(() => {
      busy = false;
      say("Type the PIN to open Venuebox's settings.");
      show();
    }, r.waitMs);
  } else say("Wrong PIN.", true);
  show();
}

for (const b of $("pad").querySelectorAll("button")) {
  if (/^\d$/.test(b.textContent)) b.onclick = () => digit(b.textContent);
}
$("cancel").onclick = () => api.cancel();
$("enter").onclick = enter;
addEventListener("keydown", (e) => {
  if (/^\d$/.test(e.key)) digit(e.key);
  else if (e.key === "Backspace") (pin = pin.slice(0, -1)), show();
  else if (e.key === "Enter") enter();
  else if (e.key === "Escape") api.cancel();
});
show();
