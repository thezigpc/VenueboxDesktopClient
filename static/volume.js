// The volume overlay: the app calls show(text, level, muted) on each press (executeJavaScript).
let timer;
window.show = (text, level, muted) => {
  const box = document.getElementById("box");
  document.getElementById("t").textContent = text;
  document.getElementById("fill").style.width = Math.max(0, Math.min(100, level)) + "%";
  box.classList.toggle("muted", muted);
  box.classList.remove("hide");
  clearTimeout(timer);
  timer = setTimeout(() => box.classList.add("hide"), 1500);
};
