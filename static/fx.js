"use strict";
/* Money motion: coins, cash notes, the savings jar and card tilt. Nothing moves if the device asks for less motion. */
const coinArt = (sym = "₹") => `<svg viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="19" fill="#c8901f"/><circle cx="20" cy="19" r="18" fill="#f6c945"/>
<circle cx="20" cy="19" r="13" fill="none" stroke="#c8901f" stroke-width="1.6"/><path d="M9 14a13 13 0 0 1 9-7" fill="none" stroke="#fff3bd" stroke-width="2.4" stroke-linecap="round"/>
<text x="20" y="25" text-anchor="middle" font-size="17" font-weight="800" fill="#8a5d0c">${esc(sym)}</text></svg>`;
const noteArt = (sym = "₹") => `<svg viewBox="0 0 68 38" aria-hidden="true"><rect x="1" y="1" width="66" height="36" rx="6" fill="#59b98a"/><rect x="6" y="6" width="56" height="26" rx="4" fill="none" stroke="#d9f5e6" stroke-width="1.6"/>
<circle cx="34" cy="19" r="9" fill="#d9f5e6"/><text x="34" y="24" text-anchor="middle" font-size="13" font-weight="800" fill="#1d6b48">${esc(sym)}</text><circle cx="13" cy="19" r="2.5" fill="#d9f5e6"/><circle cx="55" cy="19" r="2.5" fill="#d9f5e6"/></svg>`;

/* decorative coins and notes drifting inside a card */
const floaters = sym => `<span class="floaters" aria-hidden="true"><i class="f1">${coinArt(sym)}</i><i class="f2">${noteArt(sym)}</i><i class="f3">${coinArt(sym)}</i><i class="f4">${coinArt(sym)}</i></span>`;

/* earned: money rains in. spent: money flies out. transfer: coins cross over. */
function burst(kind, sym, from) {
  if (still()) return;
  const n = kind === "tap" ? 9 : 18, w = innerWidth, h = innerHeight;
  const r = from?.getBoundingClientRect();
  const x0 = r ? r.left + r.width / 2 : w / 2, y0 = r ? r.top + r.height / 2 : h * .6;
  for (let i = 0; i < n; i++) {
    const el = document.createElement("span");
    el.className = "particle"; el.innerHTML = i % 4 === 3 ? noteArt(sym) : coinArt(sym);
    document.body.appendChild(el);
    const spin = (Math.random() - .5) * 720, spread = (Math.random() - .5);
    let frames;
    if (kind === "income") {
      const x = Math.random() * w;
      frames = [{ transform: `translate(${x}px,-60px) rotate(0)`, opacity: 1 }, { transform: `translate(${x + spread * 80}px,${h * .85}px) rotate(${spin}deg)`, opacity: 0 }];
    } else if (kind === "transfer") {
      const y = y0 + spread * 120;
      frames = [{ transform: `translate(-50px,${y}px)`, opacity: 1 }, { transform: `translate(${w / 2}px,${y - 90}px) rotate(${spin}deg)`, opacity: 1 }, { transform: `translate(${w + 50}px,${y}px) rotate(${spin * 2}deg)`, opacity: 0 }];
    } else {
      const x = x0 + spread * Math.min(w, 420);
      frames = [{ transform: `translate(${x0}px,${y0}px) scale(.4)`, opacity: 1 }, { transform: `translate(${x}px,${y0 - 120 - Math.random() * 140}px) rotate(${spin / 2}deg)`, opacity: 1, offset: .45 },
      { transform: `translate(${x + spread * 90}px,${y0 + 160}px) rotate(${spin}deg)`, opacity: 0 }];
    }
    el.animate(frames, { duration: 900 + Math.random() * 600, delay: i * 30, easing: "cubic-bezier(.3,.6,.5,1)", fill: "both" }).onfinish = () => el.remove();
  }
}

/* savings jar: the fill level is the share of this month's earnings not yet spent */
function jar(level, sym) {
  const count = Math.round(level * 24);
  let coins = "";
  for (let i = 0; i < count; i++) {
    const row = Math.floor(i / 4), col = i % 4;
    coins += `<g style="animation-delay:${i * 35}ms" class="drop"><ellipse cx="${27 + col * 19 + (row % 2) * 6}" cy="${118 - row * 14}" rx="11" ry="7" fill="#c8901f"/><ellipse cx="${27 + col * 19 + (row % 2) * 6}" cy="${115 - row * 14}" rx="11" ry="7" fill="#f6c945" stroke="#c8901f"/></g>`;
  }
  return `<svg class="jar" viewBox="0 0 120 140" aria-hidden="true">${coins}
    <path d="M30 14h60v10c14 6 20 14 20 28v62c0 12-9 20-22 20H32c-13 0-22-8-22-20V52c0-14 6-22 20-28z" fill="none" stroke="currentColor" stroke-width="4" stroke-linejoin="round"/>
    <rect x="26" y="4" width="68" height="12" rx="5" fill="var(--hide)" stroke="var(--stitch)" stroke-width="1.5"/>
    <path d="M20 58v46" stroke="currentColor" stroke-width="4" stroke-linecap="round" opacity=".25"/></svg>`;
}

/* the balance card leans toward the mouse */
function tilt(el) {
  if (!el || still() || !matchMedia("(hover: hover)").matches) return;
  el.onpointermove = e => {
    const r = el.getBoundingClientRect(), x = (e.clientX - r.left) / r.width - .5, y = (e.clientY - r.top) / r.height - .5;
    el.style.transform = `perspective(900px) rotateY(${x * 7}deg) rotateX(${-y * 7}deg)`;
    el.style.setProperty("--mx", `${(x + .5) * 100}%`); el.style.setProperty("--my", `${(y + .5) * 100}%`);
  };
  el.onpointerleave = () => el.style.transform = "";
}

/* a few coins and notes falling slowly behind everything */
function rain(sym) {
  const box = document.getElementById("rain");
  box.innerHTML = Array.from({ length: innerWidth > 960 ? 14 : 8 }, (_, i) => {
    const note = i % 3 === 2, left = (i * 37 + 7) % 96, size = note ? 38 + (i % 2) * 10 : 14 + (i * 7) % 16;
    return `<i style="left:${left}%;width:${size}px;animation-duration:${16 + (i * 5) % 13}s;animation-delay:-${(i * 7) % 23}s">${note ? noteArt(sym) : coinArt(sym)}</i>`;
  }).join("");
}

/* two piles of coins: the taller one is the bigger amount */
function stacks(earned, spent, sym, fmt) {
  const top = Math.max(earned, spent, 1);
  const pile = (value, label, cls) => {
    const n = value > 0 ? Math.max(1, Math.round(value / top * 10)) : 0;
    return `<div class="pile ${cls}"><div class="coins">${Array.from({ length: n }, (_, i) => `<i style="animation-delay:${i * 70}ms"></i>`).join("")}${n ? `<b>${coinArt(sym)}</b>` : ""}</div>
      <strong>${fmt(value)}</strong><small>${label}</small></div>`;
  };
  return `<div class="piles">${pile(earned, "Earned", "gain")}${pile(spent, "Spent", "loss")}</div>`;
}

/* a ring spreads from where a main button is pressed */
document.addEventListener("pointerdown", e => {
  const b = e.target.closest(".btn,.quick button,.chip");
  if (!b || still()) return;
  const r = b.getBoundingClientRect(), s = document.createElement("span"), size = Math.max(r.width, r.height) * 2;
  s.className = "ripple";
  s.style.cssText = `width:${size}px;height:${size}px;left:${e.clientX - r.left - size / 2}px;top:${e.clientY - r.top - size / 2}px`;
  b.appendChild(s); setTimeout(() => s.remove(), 600);
});
