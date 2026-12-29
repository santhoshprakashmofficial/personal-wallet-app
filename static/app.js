"use strict";
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const app = $("#app"), nav = $("#nav"), sheet = $("#sheet");
let me = null, cfg = { signup: true }, data = null, view = "home", month = null;
let filter = { q: "", kind: "", from: "", to: "" };
/* Answers are kept in memory, so a screen opens at once and is then refreshed. Cleared on log out. */
let cache = {}, inflight = {}, turn = 0, shownBalance = null;
function get(path) {
  return inflight[path] ||= api(path).then(r => cache[path] = r).finally(() => delete inflight[path]);
}
const summaryPath = () => `summary?today=${today()}&month=${month || today().slice(0, 7)}`;
const typing = () => app.contains(document.activeElement) && document.activeElement.matches("input,select");

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = n => (n < 0 ? "-" : "") + me.currency + Math.abs(n).toLocaleString("en-IN", { maximumFractionDigits: 2, minimumFractionDigits: n % 1 ? 2 : 0 });
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const today = () => iso(new Date());
const yesterday = () => { const d = new Date(); d.setDate(d.getDate() - 1); return iso(d); };
const niceDay = s => s === today() ? "Today" : s === yesterday() ? "Yesterday" :
  new Date(s + "T00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: s.slice(0, 4) === today().slice(0, 4) ? undefined : "numeric" });
const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { } } };
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

const icon = n => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICONS[n] || ICONS.box}</svg>`;
/* accounts made before icons existed stored an emoji */
const OLD = { "🍽️": "food", "🛒": "cart", "🛵": "travel", "🧾": "bill", "🏠": "rent", "🛍️": "bag", "💊": "health", "🎬": "fun", "📦": "box", "💼": "salary", "📈": "trend", "🎁": "gift", "💰": "coin" };
const catIcon = v => OLD[v] || (ICONS[v] ? v : "box");
const PICKABLE = ["food", "cart", "travel", "car", "fuel", "plane", "bill", "power", "wifi", "phone", "rent", "repair", "bag", "health", "fit", "school", "pet", "heart", "fun", "gift", "salary", "trend", "coin", "box"];
const accIcon = n => /cash/i.test(n) ? "cash" : /upi|pay|phone/i.test(n) ? "phone" : /bank|sav/i.test(n) ? "bank" : "wallet";

/* Quotes: proverbs, authors long out of copyright, and our own short lines */
const QUOTES = [
  ["Beware of little expenses; a small leak will sink a great ship.", "Benjamin Franklin"],
  ["Little drops of water make the mighty ocean.", "Proverb"],
  ["It is not the man who has too little, but the man who craves more, that is poor.", "Seneca"],
  ["A man is rich in proportion to the number of things which he can afford to let alone.", "Henry David Thoreau"],
  ["An investment in knowledge pays the best interest.", "Benjamin Franklin"],
  ["Cut your coat according to your cloth.", "Proverb"],
  ["Take care of the pence, and the pounds will take care of themselves.", "Proverb"],
  ["He who buys what he does not need, steals from himself.", "Proverb"],
  ["A journey of a thousand miles begins with a single step.", "Lao Tzu"],
  ["Well begun is half done.", "Proverb"],
  ["Waste not, want not.", "Proverb"],
  ["Lost time is never found again.", "Benjamin Franklin"],
  ["Rome was not built in a day.", "Proverb"],
  ["Spend not where you may save; spare not where you must spend.", "John Ray"],
  ["Who is rich? He that is content.", "Benjamin Franklin"],
  ["Save for a rainy day.", "Proverb"],
  ["No gain without pain.", "Proverb"],
  ["If you would be wealthy, think of saving as well as of getting.", "Benjamin Franklin"],
  ["Slow and steady wins the race.", "Aesop"],
  ["They can because they think they can.", "Virgil"],
  ["Nothing great was ever achieved without enthusiasm.", "Ralph Waldo Emerson"],
  ["It is not because things are difficult that we do not dare; it is because we do not dare that they are difficult.", "Seneca"],
  ["Great works are performed not by strength but by perseverance.", "Samuel Johnson"],
  ["Fall seven times, stand up eight.", "Japanese proverb"],
  ["Little by little, one travels far.", "Proverb"],
  ["Where there is a will, there is a way.", "Proverb"],
  ["Fortune favours the brave.", "Proverb"],
  ["Diligence is the mother of good luck.", "Benjamin Franklin"],
  ["Dripping water hollows out stone.", "Ovid"],
  ["Small steps every day still climb the mountain.", "Today's push"],
  ["Your future self will thank you for what you save today.", "Today's push"],
  ["Earn with pride, spend with purpose.", "Today's push"],
  ["One good money choice today makes the next one easier.", "Today's push"],
  ["You are allowed to start again, as many times as it takes.", "Today's push"],
  ["Dream big, start small, and write down every rupee.", "Today's push"],
  ["Progress counts, even when nobody is watching.", "Today's push"],
  ["Work hard in silence; let your savings make the noise.", "Today's push"],
];
const dayNumber = () => { const d = new Date(); return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5); };

function theme(t, m) {
  document.documentElement.dataset.theme = t; document.documentElement.dataset.mode = m;
  store.set("theme", t); store.set("mode", m);
  paintBars();
}
/* The phone's own top and bottom bars take this colour: match the menu when signed in, the page otherwise. */
function paintBars() {
  const css = getComputedStyle(document.documentElement);
  $('meta[name="theme-color"]').content = css.getPropertyValue(document.body.classList.contains("in-app") ? "--card" : "--bg").trim();
}
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", paintBars);

let toastTimer;
function toast(msg) {
  const t = $("#toast");
  (sheet.open ? sheet : document.body).appendChild(t);
  t.innerHTML = icon("check") + esc(msg); t.classList.add("show");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("show"), 2600);
}

async function api(path, method = "GET", body) {
  let r;
  if (method !== "GET") inflight = {};
  try {
    r = await fetch("/api/" + path, { method, headers: { "X-Wallet": "1", "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  } catch { throw new Error("No internet connection. Try again."); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401 && me) { me = null; closeSheet(); showAuth(); }
    throw Object.assign(new Error(j.error || "Something went wrong. Try again."), { exists: j.exists });
  }
  return j;
}

function onSubmit(form, fn) {
  form.addEventListener("submit", async e => {
    e.preventDefault();
    const btn = $("[type=submit]", form), err = $(".error", form);
    if (btn.disabled) return;
    btn.disabled = true; btn.classList.add("busy"); err.textContent = "";
    try { await fn(Object.fromEntries(new FormData(form))); }
    catch (ex) { err.textContent = ex.message; }
    btn.disabled = false; btn.classList.remove("busy");
  });
}

const field = (label, name, attrs = "") => {
  const input = `<input id="f_${name}" name="${name}" ${attrs}>`;
  return `<label for="f_${name}">${label}</label>` + (attrs.includes('type="password"')
    ? `<div class="secret">${input}<button type="button" class="eye" aria-label="Show password" aria-pressed="false">${icon("eye")}</button></div>` : input);
};
document.addEventListener("click", e => {
  const b = e.target.closest(".eye");
  if (!b) return;
  const input = b.previousElementSibling, show = input.type === "password";
  input.type = show ? "text" : "password";
  b.setAttribute("aria-pressed", show); b.setAttribute("aria-label", show ? "Hide password" : "Show password");
  b.innerHTML = icon(show ? "eyeoff" : "eye");
});
const submit = (text, ic = "check") => `<p class="error" role="alert"></p><button class="btn" type="submit">${icon(ic)}${text}</button>`;

/* ---------- sign in / sign up ---------- */
function showAuth(mode, carry = {}) {
  me = null; view = "home"; month = null; data = null; filter = { q: "", kind: "", from: "", to: "" };
  cache = {}; inflight = {}; shownBalance = null; rain("₹");
  nav.hidden = true; document.body.classList.remove("in-app"); paintBars();
  mode = mode || (cfg.signup && !store.get("known") ? "signup" : "password");
  if (!cfg.signup) mode = "password";
  const titles = {
    password: ["Log in", "Use your username or phone number."],
    signup: ["Create account", "One account for each phone number."],
  };
  const forms = {
    password: [field("Username or phone number", "identifier", `autocomplete="username" required value="${esc(carry.phone || "")}"`) +
      field("Password", "password", 'type="password" autocomplete="current-password" minlength="8" required'), "Log in"],
    signup: [`<label for="f_phone">Phone number</label><div class="withbtn">
        <input id="f_phone" name="phone" type="tel" inputmode="tel" autocomplete="tel" required placeholder="10-digit mobile">
        <button type="button" class="chip" id="send">Get OTP</button></div>
      <div class="code" id="code" role="status" hidden></div>
` +
      field("OTP", "otp", 'readonly tabindex="-1" autocomplete="off" placeholder="Tap Get OTP"') +
      field("Your name", "name", 'autocomplete="name" required maxlength="60"') +
      field("Username", "username", 'autocomplete="username" autocapitalize="none" required maxlength="30"') +
      field("Password (8+ characters)", "password", 'type="password" autocomplete="new-password" minlength="8" required'), "Create account"],
  };
  app.innerHTML = `<div class="auth">
    <aside class="wallet hero">${floaters("₹")}<span class="mark">${icon("wallet")}</span><h1>Wallet</h1><p>Know what you earn and what you spend.</p>
      <ul><li>${icon("plus")}Add a spend in a few taps</li><li>${icon("reports")}See where your money goes</li><li>${icon("phone")}Works on phone and computer</li></ul></aside>
    <section class="panel rise">
      <h2>${titles[mode][0]}</h2><p class="muted">${titles[mode][1]}</p>
      ${carry.note ? `<p class="note" role="status">${icon("user")}${esc(carry.note)}</p>` : ""}
      ${cfg.signup ? `<div class="seg">${[["password", "Log in"], ["signup", "Create account"]].map(([m, t]) => `<button type="button" data-auth="${m}" aria-pressed="${m === mode}">${t}</button>`).join("")}</div>` : ""}
      <form>${forms[mode][0]}${submit(forms[mode][1], "right")}</form>
      ${mode === "password" ? '<p class="muted">Forgot your password? Ask the admin to reset it.</p>' : ""}
    </section></div>`;
  $$("[data-auth]").forEach(b => b.onclick = () => showAuth(b.dataset.auth));
  if (carry.note) $("#f_password").focus();
  const form = $("form", app), send = $("#send", app);
  const toLogin = () => showAuth("password", { phone: form.phone.value, note: "This number is already registered. Log in." });
  if (send) {
    form.phone.oninput = () => { form.otp.value = ""; $("#code").hidden = true; };
    send.onclick = async () => {
      const err = $(".error", form); err.textContent = "";
      if (!form.phone.value.trim()) { err.textContent = "Enter your phone number first."; return; }
      send.disabled = true;
      try {
        const { code } = await api("otp/send", "POST", { phone: form.phone.value });
        const box = $("#code");
        form.otp.value = code;
        box.innerHTML = `<small>Your OTP, filled in for you</small><b>${esc(code)}</b>`;
        box.hidden = false;
        send.textContent = "New OTP";
        form.elements.name.focus();
      } catch (ex) {
        if (ex.exists) return toLogin();
        err.textContent = ex.message;
      }
      send.disabled = false;
    };
  }
  onSubmit(form, async v => {
    if (mode === "signup" && !v.otp) throw new Error("Tap Get OTP first.");
    try { enter(await api(mode === "signup" ? "register" : "login", "POST", v)); }
    catch (ex) { if (ex.exists) toLogin(); else throw ex; }
  });
}

function enter(u) {
  me = u; store.set("known", "1"); theme(u.theme, u.mode); document.body.classList.add("in-app"); rain(u.currency);
  const v = location.hash.slice(1);
  window.history.replaceState({ v: VIEWS[v] ? v : "home", d: 0 }, "", "#" + (VIEWS[v] ? v : "home"));
  go(VIEWS[v] ? v : "home", false);
  paintBars(); autoLocate();
}

/* ---------- navigation: back button and the phone's back gesture both work ---------- */
const TABS = [["home", "Home"], ["history", "History"], ["reports", "Reports"], ["settings", "Settings"]];
function drawNav() {
  const b = ([v, t]) => `<button data-v="${v}" ${view === v ? 'aria-current="page"' : ""}>${icon(v)}<span>${t}</span></button>`;
  nav.innerHTML = `<div class="brand">${icon("wallet")}Wallet</div>` + TABS.slice(0, 2).map(b).join("") +
    `<button class="add"><i>${icon("plus")}</i><span>Add entry</span></button>` + TABS.slice(2).map(b).join("");
  nav.hidden = false;
  $$("[data-v]", nav).forEach(x => x.onclick = () => go(x.dataset.v));
  $(".add", nav).onclick = () => entrySheet();
}
const goBack = () => (window.history.state?.d > 0) ? window.history.back() : go("home");
window.addEventListener("popstate", e => {
  if (!me) return;
  if (sheet.open) sheet.close();
  const v = e.state?.v || "home";
  if (v !== view) go(v, false);
});

async function load() { data = await get(summaryPath()); }

function skeleton() {
  app.innerHTML = `<div class="page skel" aria-busy="true"><div class="boot"><span class="coinflip"></span></div>
    <i style="height:190px"></i><i style="height:84px"></i><i style="height:120px"></i></div>`;
}
function failed(ex, v) {
  app.innerHTML = `<div class="empty">${esc(ex.message)}<button class="btn" id="retry">Try again</button></div>`;
  $("#retry").onclick = () => go(v, false);
}

async function go(v, push = true) {
  const changed = v !== view || !app.querySelector(".page:not(.skel)");
  if (push && v !== view) window.history.pushState({ v, d: (window.history.state?.d || 0) + 1 }, "", "#" + v);
  if (changed) window.scrollTo(0, 0);
  if (v === "home") month = null;
  view = v; drawNav();
  const n = ++turn, path = summaryPath(), old = cache[path];
  const stale = () => n !== turn || view !== v || !me;
  const fail = ex => { if (!stale()) failed(ex, v); };
  if (old) { data = old; Promise.resolve(VIEWS[v](changed)).catch(fail); } // show what we have now
  else if (changed) skeleton();
  try {
    const fresh = await get(path);
    if (stale()) return;
    data = fresh;
    if (!old) await VIEWS[v](changed);
    else if (JSON.stringify(old) !== JSON.stringify(fresh) && !typing()) await VIEWS[v](false);
  } catch (ex) {
    if (!old) fail(ex); else if (!stale()) toast(ex.message);
  }
}

/* page frame: heading, back button, help, and the date/time/place strip */
function page(title, hint, inner, animate, actions = "") {
  app.innerHTML = `<div class="page ${animate ? "rise" : ""} v-${view}">
    <header class="top">${view === "home" ? "" : `<button class="round" id="back" aria-label="Back" title="Back">${icon("back")}</button>`}
      <div class="grow"><h1>${title}</h1><p class="muted">${hint}</p></div>${actions}
      <button class="round" id="help" aria-label="Help" title="How to use">${icon("help")}</button></header>
    <div class="strip"><span>${icon("calendar")}<span id="date"></span></span><span>${icon("clock")}<span id="clock"></span></span>
      <button id="place" title="Change location">${icon("pin")}<span id="city">${esc(locating ? "Finding…" : placeText())}</span></button></div>
    ${inner}</div>`;
  if ($("#back")) $("#back").onclick = goBack;
  $("#help").onclick = helpSheet;
  $("#place").onclick = placeSheet;
  tick();
}
function tick() {
  if (!$("#clock")) return;
  const d = new Date();
  $("#clock").textContent = d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true });
  $("#date").textContent = d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}
setInterval(tick, 1000);

/* Location: only the device's own position, or a place the person types. A guess from the
   internet address is often a different city, so none is shown. */
const placeText = () => store.get("place") || "Set location";
const showPlace = text => { if ($("#city")) $("#city").textContent = text || placeText(); };
const position = opts => new Promise((ok, no) => navigator.geolocation.getCurrentPosition(ok, no, opts));
let locating = false;
/* returns "" when it worked, otherwise what to tell the person */
async function locate() {
  if (!navigator.geolocation) return "This browser can't share a location. Type your place below.";
  if (locating) return "Still finding your location.";
  locating = true; showPlace("Finding…");
  let problem = "";
  try {
    let p;
    try { p = await position({ enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }); }
    catch (e) { // GPS can be slow indoors: settle for Wi-Fi or mobile network position
      if (e.code === 1) throw e;
      p = await position({ enableHighAccuracy: false, timeout: 15000, maximumAge: 300000 });
    }
    const { latitude: lat, longitude: lon } = p.coords;
    let name = "";
    // our own server first (ad blockers can't stop it), then a direct lookup
    try { name = (await api(`place?lat=${lat}&lon=${lon}`)).name; } catch { }
    if (!name) try {
      const r = await fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=en`);
      const j = r.ok ? await r.json() : {};
      name = [...new Set([j.locality, j.city || j.principalSubdivision].filter(Boolean))].join(", ");
    } catch { }
    if (!name) {
      name = `${lat.toFixed(3)}, ${lon.toFixed(3)}`;
      problem = "Found your position, but no place name came back. Type your area below to replace the numbers.";
    }
    store.set("place", name); store.set("typed", "");
  } catch (e) {
    if (e.code === 1 && !store.get("typed")) store.set("place", "");
    problem = e.code === 1 ? "Location is blocked. Allow it for this site in your browser settings, and allow location for the browser in your phone settings." :
      "Your device didn't give a position. Turn on location (GPS) and try again.";
  }
  locating = false; showPlace();
  return problem;
}
/* On opening the app: refresh if already allowed, ask once if not asked yet. A typed place stays. */
async function autoLocate() {
  if (store.get("typed")) return;
  let state = "";
  try { state = (await navigator.permissions.query({ name: "geolocation" })).state; } catch { }
  if (state === "denied") { store.set("place", ""); return showPlace(); }
  if (state === "granted" || !store.get("askedPlace")) { store.set("askedPlace", "1"); locate(); }
}
function placeSheet() {
  openSheet("Your location", `<p class="muted">Showing: <b id="now">${esc(placeText())}</b></p>
    <button type="button" class="btn" id="gps">${icon("pin")}Use my current location</button>
    <p class="error" id="gpsmsg" role="status"></p>
    <form>${field("Or type your area and city", "place", `maxlength="60" required placeholder="Anna Nagar, Madurai" value="${esc(store.get("typed") ? placeText() : "")}"`)}
    ${submit("Save this place")}</form>
    <p class="muted">Place names © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors.</p>`);
  $("#gps").onclick = async () => {
    const btn = $("#gps"); btn.disabled = true; $("#gpsmsg").textContent = "";
    const problem = await locate();
    if (!btn.isConnected) return;
    btn.disabled = false; $("#gpsmsg").textContent = problem; $("#now").textContent = placeText();
    if (!problem) toast("Location updated");
  };
  onSubmit($("form", sheet), async v => {
    const text = v.place.trim();
    if (!text) throw new Error("Type your area and city.");
    store.set("place", text); store.set("typed", "1");
    showPlace(); $("#now").textContent = text; toast("Location saved");
  });
}

function helpSheet() {
  const item = (i, t, d) => `<div class="row"><span class="ico">${icon(i)}</span><span class="mid wrap"><b>${t}</b><small>${d}</small></span></div>`;
  openSheet("How to use", `<div class="card">
    ${item("plus", "Add money in or out", "Press the round + button. Pick Spent, Earned or Transfer, type the amount and save.")}
    ${item("edit", "Fix a mistake", "Tap any entry to change or delete it.")}
    ${item("back", "Go back", "Use the arrow at the top, or your phone's back button.")}
    ${item("history", "Find old entries", "History has search, date filters and CSV download.")}
    ${item("reports", "See where money goes", "Reports shows each month by day and by category.")}
    ${item("settings", "Make it yours", "Change theme, budget, accounts and categories in Settings.")}
    ${item("pin", "Location", "Tap the place name to use your current location or type it.")}</div>`);
}

function countUp(el, value, from = 0) {
  if (still() || !el) return;
  const start = performance.now();
  const step = now => {
    const p = Math.min(1, (now - start) / 600);
    el.textContent = money(p === 1 ? value : Math.round(from + (value - from) * (1 - (1 - p) ** 3)));
    if (p < 1 && el.isConnected) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function txRow(t) {
  const tr = t.kind === "transfer";
  const title = tr ? `${t.account} to ${t.to_account}` : (t.category || "No category");
  const sub = [t.note, tr ? "Transfer" : t.account].filter(Boolean).join(", ");
  const sign = t.kind === "income" ? "+" : t.kind === "expense" ? "-" : "";
  return `<button class="row" data-tx="${t.id}"><span class="ico ${t.kind}">${icon(tr ? "transfer" : catIcon(t.icon))}</span>
    <span class="mid"><b>${esc(title)}</b><small>${esc(sub)}</small></span>
    <span class="amt ${t.kind === "income" ? "in" : t.kind === "expense" ? "out" : ""}">${sign}${esc(money(t.amount))}</span>${icon("right")}</button>`;
}
function grouped(list) {
  let day = "", html = "";
  for (const t of list) {
    if (t.day !== day) { html += `${day ? "</div>" : ""}<h2>${niceDay(t.day)}</h2><div class="card">`; day = t.day; }
    html += txRow(t);
  }
  return html ? html + "</div>" : "";
}
function bindRows(list) {
  $$("[data-tx]").forEach(b => b.onclick = () => entrySheet(list.find(t => t.id == b.dataset.tx)));
}
function budgetBar(label, used, limit) {
  const left = Math.round((limit - used) * 100) / 100;
  return `<div class="line"><b>${label}</b><span class="${left < 0 ? "out" : "muted"}">${esc(money(Math.abs(left)))} ${left < 0 ? "over" : "left"}</span></div>
    <div class="bar"><i class="${left < 0 ? "over" : ""}" style="width:${Math.min(100, used / limit * 100)}%"></i></div>`;
}
const emptyBox = (ic, text, button = "") => `<div class="empty"><span class="big">${ic === "wallet" ? '<span class="stack">' + noteArt(me.currency) + coinArt(me.currency) + "</span>" : icon(ic)}</span><p>${text}</p>${button}</div>`;

let quoteShift = 0;
function home(animate) {
  const [quote, author] = QUOTES[(dayNumber() + quoteShift) % QUOTES.length];
  const hour = new Date().getHours();
  const saved = Math.round((data.income - data.expense) * 100) / 100;
  const level = data.income > 0 ? Math.max(0, Math.min(1, saved / data.income)) : 0;
  const jarText = !data.income ? "Add an earning and watch the jar fill." :
    saved < 0 ? `You spent ${money(-saved)} more than you earned this month.` : `You kept ${Math.floor(level * 100)}% of this month's earnings.`;
  page(`${hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening"}, ${esc(me.name.split(" ")[0])}`, "Your money at a glance",
    `<figure class="quote">${icon("quote")}<div><blockquote>${esc(quote)}</blockquote><figcaption>${esc(author)}</figcaption></div><button type="button" class="round" id="nextquote" aria-label="Another quote" title="Another quote">${icon("transfer")}</button></figure>
    <div class="cols"><div>
      <section class="wallet live" id="card" title="Tap for coins"><span class="notes" aria-hidden="true">${noteArt(me.currency)}${noteArt(me.currency)}${noteArt(me.currency)}</span>${floaters(me.currency)}<small>Total balance</small><div class="balance" id="bal">${esc(money(data.balance))}</div>
        <div class="flow"><div><small>${icon("down")}Earned this month</small><b>${esc(money(data.income))}</b></div>
        <div><small>${icon("up")}Spent this month</small><b>${esc(money(data.expense))}</b></div></div></section>
      <div class="quick">
        <button data-quick="expense"><span class="orb out-orb">${icon("up")}</span>Spent</button>
        <button data-quick="income"><span class="orb in-orb">${icon("down")}</span>Earned</button>
        <button data-quick="transfer"><span class="orb move-orb">${icon("transfer")}</span>Transfer</button></div>
      <div class="pockets">${data.accounts.map(a => `<button class="pocket" data-acc="${a.id}" title="Edit ${esc(a.name)}"><small>${icon(accIcon(a.name))}${esc(a.name)}</small><b>${esc(money(a.balance))}</b></button>`).join("")}</div>
      <div class="card pad budget"><div class="line"><span>Spent today</span><b>${esc(money(data.today))}</b></div>
        ${me.budget ? `<div class="gap">${budgetBar("Monthly budget", data.expense, me.budget)}</div>` : '<button class="link" id="setbudget">Set a monthly budget</button>'}</div>
      <button class="card pad jarbox" id="jar" title="Shake the jar">${jar(level, me.currency)}<span><b>Savings jar</b><strong>${esc(money(Math.max(0, saved)))}</strong><small>${esc(jarText)}</small></span></button>
    </div><div>
      ${data.recent.length ? grouped(data.recent) + '<button class="btn ghost" id="all">' + icon("history") + "See all entries</button>"
      : emptyBox("wallet", "No entries yet. Add your first spend or earning.", `<button class="btn" id="first">${icon("plus")}Add entry</button>`)}
    </div></div>`, animate);
  $$("[data-acc]").forEach(b => b.onclick = () => accountSheet(data.accounts.find(a => a.id == b.dataset.acc)));
  if ($("#all")) $("#all").onclick = () => go("history");
  if ($("#first")) $("#first").onclick = () => entrySheet();
  if ($("#setbudget")) $("#setbudget").onclick = () => go("settings");
  bindRows(data.recent);
  $$("[data-quick]").forEach(b => b.onclick = () => entrySheet(null, b.dataset.quick));
  $("#card").onclick = () => burst("tap", me.currency, $("#card"));
  $("#jar").onclick = () => {
    const j = $("#jar .jar");
    if (!still()) j.animate([0, -9, 8, -6, 4, 0].map(d => ({ transform: `rotate(${d}deg)` })), 500);
    burst("tap", me.currency, j);
  };
  tilt($("#card"));
  if (animate || shownBalance !== data.balance) countUp($("#bal"), data.balance, shownBalance ?? 0);
  shownBalance = data.balance;
  $("#nextquote").onclick = () => {
    quoteShift++;
    const [q, a] = QUOTES[(dayNumber() + quoteShift) % QUOTES.length], box = $(".quote");
    $("blockquote", box).textContent = q; $("figcaption", box).textContent = a;
    if (!still()) box.animate([{ opacity: 0, transform: "rotateX(70deg)" }, { opacity: 1, transform: "none" }], { duration: 450, easing: "ease-out" });
  };
}

const query = extra => new URLSearchParams(Object.entries({ ...filter, ...extra }).filter(([, v]) => v !== "")).toString();
async function historyView(animate) {
  page("History", "Tap an entry to change it",
    `<input type="search" id="q" placeholder="Search note, category or account" aria-label="Search" value="${esc(filter.q)}">
    <div class="filters"><label>From<input type="date" id="from" value="${filter.from}"></label><label>To<input type="date" id="to" value="${filter.to}"></label></div>
    <div class="seg">${[["", "All"], ["expense", "Spent"], ["income", "Earned"], ["transfer", "Transfer"]].map(([k, t]) => `<button data-k="${k}" aria-pressed="${filter.kind === k}">${t}</button>`).join("")}</div>
    <div id="list"></div><button class="btn ghost" id="more" hidden>Show more</button>`,
    animate, `<a class="round" id="csv" href="/api/export.csv" download="wallet.csv" aria-label="Download CSV" title="Download CSV">${icon("download")}</a>`);
  let items = [], seq = 0;
  async function fetchList(append) {
    const n = ++seq;
    const path = "tx?" + query({ offset: append ? items.length : 0 });
    if (!append && cache[path]) draw(cache[path].items, cache[path].more);
    const r = await get(path);
    if (n !== seq || view !== "history") return;
    draw(append ? items.concat(r.items) : r.items, r.more);
  }
  function draw(list, more) {
    items = list;
    $("#list").innerHTML = grouped(items) || emptyBox("history", "No entries match. Change the search or dates.");
    $("#more").hidden = !more;
    $("#csv").href = "/api/export.csv?" + query();
    bindRows(items);
  }
  const reload = () => fetchList().catch(e => toast(e.message));
  let timer;
  $("#q").oninput = e => { filter.q = e.target.value; clearTimeout(timer); timer = setTimeout(reload, 250); };
  $("#from").onchange = e => { filter.from = e.target.value; reload(); };
  $("#to").onchange = e => { filter.to = e.target.value; reload(); };
  $$("[data-k]").forEach(b => b.onclick = () => {
    filter.kind = b.dataset.k;
    $$("[data-k]").forEach(x => x.setAttribute("aria-pressed", x === b));
    reload();
  });
  $("#more").onclick = () => fetchList(true).catch(e => toast(e.message));
  await fetchList();
}

function reports(animate) {
  const [y, m] = data.month.split("-").map(Number);
  const count = new Date(y, m, 0).getDate();
  const max = Math.max(1, ...Object.values(data.daily));
  const bars = Array.from({ length: count }, (_, i) => {
    const d = `${data.month}-${String(i + 1).padStart(2, "0")}`, v = data.daily[d] || 0;
    return `<button data-day="${d}" title="${niceDay(d)}: ${esc(money(v))}" aria-label="${niceDay(d)}: ${esc(money(v))}"><i style="height:${v / max * 100}%;animation-delay:${i * 12}ms"></i></button>`;
  }).join("");
  const section = (kind, title, total) => {
    const list = data.by_category.filter(c => c.kind === kind);
    if (!list.length) return "";
    return `<h2>${title}</h2><div class="card">${list.map(c => {
      const limit = data.categories.find(x => x.id === c.id)?.budget || 0;
      const left = Math.round((limit - c.total) * 100) / 100;
      return `<div class="row"><span class="ico ${kind}">${icon(catIcon(c.icon))}</span><span class="mid">
        <span class="line"><b>${esc(c.name)}</b><b>${esc(money(c.total))}</b></span>
        <div class="bar"><i class="${limit && left < 0 ? "over" : ""}" style="width:${Math.min(100, c.total / (limit || total) * 100)}%"></i></div>
        <small>${limit ? `${esc(money(Math.abs(left)))} ${left < 0 ? "over" : "left"} of ${esc(money(limit))}` : `${Math.round(c.total / total * 100)}% of total`}</small></span></div>`;
    }).join("")}</div>`;
  };
  const saved = Math.round((data.income - data.expense) * 100) / 100;
  page("Reports", "One month at a time",
    `<div class="month"><button class="round" id="prev" aria-label="Previous month">${icon("left")}</button><b>${new Date(y, m - 1).toLocaleDateString("en-IN", { month: "long", year: "numeric" })}</b><button class="round" id="next" aria-label="Next month">${icon("right")}</button></div>
    <div class="cols"><div>
      <div class="card pad">${stacks(data.income, data.expense, me.currency, n => esc(money(n)))}<div class="line"><span>Earned</span><b class="in">${esc(money(data.income))}</b></div>
        <div class="line"><span>Spent</span><b class="out">${esc(money(data.expense))}</b></div>
        <div class="line total"><span>${saved < 0 ? "Overspent" : "Saved"}</span><b>${esc(money(Math.abs(saved)))}</b></div></div>
      <h2>Spending by day</h2><div class="card pad"><div class="muted" id="daytip">Tap a bar to see that day.</div><div class="days">${bars}</div>
        <div class="line muted"><span>1</span><span>${count}</span></div></div>
    </div><div>
      ${section("expense", "Where it went", data.expense)}${section("income", "Where it came from", data.income)}
      ${data.by_category.length ? "" : emptyBox("reports", "Nothing recorded this month.")}
    </div></div>`, animate);
  const shift = async n => {
    month = iso(new Date(y, m - 1 + n, 1)).slice(0, 7);
    const path = summaryPath(), mine = ++turn;
    if (cache[path]) { data = cache[path]; reports(); }
    try { await load(); if (mine === turn && view === "reports") reports(); } catch (e) { toast(e.message); }
  };
  $("#prev").onclick = () => shift(-1);
  $("#next").onclick = () => shift(1);
  $$("[data-day]").forEach(b => b.onclick = () => $("#daytip").textContent = `${niceDay(b.dataset.day)}: ${money(data.daily[b.dataset.day] || 0)} spent`);
}

async function shareLink() {
  const url = location.origin;
  try {
    if (navigator.share) await navigator.share({ title: "Wallet", text: "Track your money with Wallet", url });
    else { await navigator.clipboard.writeText(url); toast("Link copied"); }
  } catch (e) { if (e.name !== "AbortError") toast(url); }
}

async function settings(animate) {
  const users = cache.users || [];
  if (me.is_admin) {
    const n = turn, before = JSON.stringify([cfg, cache.users]);
    Promise.all([api("config"), get("users")]).then(([c, list]) => {
      cfg = c;
      if (n === turn && view === "settings" && !sheet.open && !typing() && JSON.stringify([c, list]) !== before) settings(false);
    }).catch(e => toast(e.message));
  }
  const themes = ["emerald", "gold", "sapphire", "ocean", "aurora", "plum", "burgundy", "rose", "copper", "graphite"];
  const themeName = { emerald: "Emerald", gold: "Black gold", sapphire: "Sapphire", ocean: "Ocean", aurora: "Aurora", plum: "Plum", burgundy: "Burgundy", rose: "Rose", copper: "Copper", graphite: "Graphite" };
  const row = (attr, ic, title, sub, right = "") => `<button class="row" ${attr}><span class="ico">${icon(ic)}</span><span class="mid"><b>${esc(title)}</b><small>${esc(sub)}</small></span><span class="amt">${right}</span>${icon("right")}</button>`;
  page("Settings", "Make Wallet yours",
    `<div class="masonry">
    <section><h2>Theme</h2><div class="card pad"><div class="themes">${themes.map(t => `<figure><button class="swatch" data-theme="${t}" data-pick="${t}" aria-label="${themeName[t]}" aria-pressed="${me.theme === t}">${icon("check")}</button><figcaption>${themeName[t]}</figcaption></figure>`).join("")}</div>
      <div class="seg gap">${["auto", "light", "dark"].map(k => `<button data-m="${k}" aria-pressed="${me.mode === k}">${k[0].toUpperCase() + k.slice(1)}</button>`).join("")}</div></div></section>
    <section><h2>Budget and profile</h2><div class="card pad"><form id="prefs">
      ${field("Name", "name", `required maxlength="60" value="${esc(me.name)}"`)}
      ${field("Monthly budget (0 for none)", "budget", `inputmode="decimal" value="${me.budget}"`)}
      ${field("Currency symbol", "currency", `required maxlength="4" value="${esc(me.currency)}"`)}
      ${submit("Save changes")}</form></div></section>
    <section><h2>Accounts</h2><div class="card">${data.accounts.map(a => row(`data-acc="${a.id}"`, accIcon(a.name), a.name, "Tap to edit", esc(money(a.balance)))).join("")}
      ${row('id="newacc"', "plus", "Add account", "Bank, card, savings")}</div></section>
    <section><h2>Categories</h2><div class="card">${data.categories.map(c => row(`data-cat="${c.id}"`, catIcon(c.icon), c.name, c.kind === "income" ? "Earned" : "Spent", c.budget ? esc(money(c.budget)) : "")).join("")}
      ${row('id="newcat"', "plus", "Add category", "Make your own")}</div></section>
    <section><h2>Invite</h2><div class="card">${row('id="share"', "share", "Share the app link", cfg.signup ? "They create their own account" : "Sign up is closed. Add them under Users.")}</div></section>
    ${me.is_admin ? `<section><h2>Users</h2><div class="card">${users.map(u => row(`data-user="${u.id}"`, "user", u.name, `${u.username}, +${u.phone}`, u.is_admin ? "Admin" : u.active ? "" : "Off")).join("")}
      ${row('id="newuser"', "plus", "Add user", "One account per phone number")}</div></section>` : ""}
    <section><h2>Security</h2><div class="card pad"><p class="muted">${esc(me.username)}, +${esc(me.phone)}</p><form id="pw">
      ${field("Current password", "current", 'type="password" autocomplete="current-password" required')}
      ${field("New password", "new", 'type="password" autocomplete="new-password" minlength="8" required')}
      ${submit("Change password")}</form></div>
      <button class="btn ghost" id="logout">${icon("logout")}Log out</button></section></div>`, animate);
  const save = async patch => { me = await api("me", "PATCH", patch); theme(me.theme, me.mode); };
  const pick = (sel, key, attr) => $$(sel).forEach(b => b.onclick = async () => {
    try {
      await save({ [key]: b.dataset[attr] });
      $$(sel).forEach(x => x.setAttribute("aria-pressed", x === b));
    } catch (e) { toast(e.message); }
  });
  pick("[data-pick]", "theme", "pick");
  pick("[data-m]", "mode", "m");
  onSubmit($("#prefs"), async v => { await save(v); await go("settings"); toast("Changes saved"); });
  onSubmit($("#pw"), async v => { await api("password", "POST", v); $("#pw").reset(); toast("Password changed"); });
  $$("[data-acc]").forEach(b => b.onclick = () => accountSheet(data.accounts.find(a => a.id == b.dataset.acc)));
  $$("[data-cat]").forEach(b => b.onclick = () => categorySheet(data.categories.find(c => c.id == b.dataset.cat)));
  $$("[data-user]").forEach(b => b.onclick = () => userSheet(users.find(u => u.id == b.dataset.user)));
  $("#share").onclick = shareLink;
  $("#newacc").onclick = () => accountSheet();
  $("#newcat").onclick = () => categorySheet();
  if (me.is_admin) $("#newuser").onclick = () => newUserSheet();
  $("#logout").onclick = async () => {
    try { await api("logout", "POST", {}); window.history.replaceState(null, "", "/"); showAuth(); } catch (e) { toast(e.message); }
  };
}
const VIEWS = { home, history: historyView, reports, settings };

/* ---------- sheets: each one adds a history step, so Back closes it ---------- */
function closeSheet() { if (sheet.open) sheet.close(); }
function openSheet(title, inner) {
  if (sheet.contains($("#toast"))) document.body.appendChild($("#toast")); // keep it: the sheet is redrawn
  sheet.innerHTML = `<div class="top"><button type="button" class="round" id="close" aria-label="Back" title="Back">${icon("back")}</button><h1 class="grow">${title}</h1></div>${inner}`;
  $("#close", sheet).onclick = closeSheet;
  $$("[id^=f_]", sheet).forEach(el => { const l = $(`label[for="${el.id}"]`, sheet); el.id = "s" + el.id; if (l) l.htmlFor = el.id; }); // the page behind has the same names
  if (!sheet.open) {
    window.history.pushState({ ...window.history.state, sheet: true }, "");
    sheet.showModal();
  }
}
sheet.addEventListener("close", () => { if (!sheet.open && $("#toast")) document.body.appendChild($("#toast")); if (!sheet.open && window.history.state?.sheet) window.history.back(); });
sheet.addEventListener("click", e => {
  const r = sheet.getBoundingClientRect();
  if (e.target === sheet && (e.clientY < r.top || e.clientY > r.bottom || e.clientX < r.left || e.clientX > r.right)) closeSheet();
});
/* wait for the sheet's history step to be removed before drawing again */
function closeAndSettle() {
  if (!sheet.open) return Promise.resolve();
  return new Promise(res => { window.addEventListener("popstate", res, { once: true }); setTimeout(res, 500); closeSheet(); });
}
async function done(msg) { await closeAndSettle(); go(view, false); toast(msg); }

function deleteButton(label, fn) {
  const b = document.createElement("button");
  const set = t => b.innerHTML = icon("trash") + t;
  b.type = "button"; b.className = "btn danger"; set(label);
  let armed = false;
  b.onclick = async () => {
    if (!armed) { armed = true; set("Tap again to delete"); setTimeout(() => { armed = false; set(label); }, 3000); return; }
    b.disabled = true;
    try { await fn(); await done("Deleted"); } catch (e) { toast(e.message); b.disabled = false; }
  };
  sheet.appendChild(b);
}

function entrySheet(t, kind = "expense") {
  const ids = data.accounts.map(a => a.id);
  const last = Number(store.get("account:" + me.id));
  const s = t ? { ...t } : { kind, amount: "", account_id: ids.includes(last) ? last : ids[0], category_id: null, note: "", day: today() };
  openSheet(t ? "Edit entry" : "New entry", `<form novalidate>
    <div class="seg">${[["expense", "Spent", "up"], ["income", "Earned", "down"], ["transfer", "Transfer", "transfer"]].map(([k, n, i]) => `<button type="button" data-kind="${k}">${icon(i)}${n}</button>`).join("")}</div>
    <input class="amount" name="amount" inputmode="decimal" placeholder="0" aria-label="Amount" autocomplete="off" value="${s.amount}">
    <div id="picks"></div>
    <label for="f_day">Date</label><div class="withbtn"><input type="date" id="f_day" name="day" value="${s.day}">
      <button type="button" class="chip" data-day="${today()}">Today</button><button type="button" class="chip" data-day="${yesterday()}">Yesterday</button></div>
    ${field("Note (optional)", "note", `maxlength="200" value="${esc(s.note)}"`)}
    ${submit(t ? "Save changes" : "Save entry")}</form>`);
  const form = $("form", sheet);
  const chips = (label, key, list, ic) => `<label>${label}</label><div class="chips">${list.map(x => `<button type="button" class="chip" data-key="${key}" data-id="${x.id}" aria-pressed="${s[key] === x.id}">${icon(ic(x))}${esc(x.name)}</button>`).join("")}</div>`;
  function picks() {
    $$("[data-kind]", sheet).forEach(b => b.setAttribute("aria-pressed", b.dataset.kind === s.kind));
    const transfer = s.kind === "transfer";
    const acc = a => accIcon(a.name);
    $("#picks").innerHTML = (transfer ? "" : chips("Category", "category_id", data.categories.filter(c => c.kind === s.kind), c => catIcon(c.icon))) +
      chips(transfer ? "From" : s.kind === "income" ? "Received in" : "Paid from", "account_id", data.accounts, acc) +
      (transfer ? chips("To", "to_account_id", data.accounts, acc) : "");
    $$("[data-key]", sheet).forEach(b => b.onclick = () => {
      s[b.dataset.key] = Number(b.dataset.id);
      $$(`[data-key="${b.dataset.key}"]`, sheet).forEach(x => x.setAttribute("aria-pressed", x === b));
    });
  }
  $$("[data-kind]", sheet).forEach(b => b.onclick = () => { if (s.kind !== b.dataset.kind) { s.kind = b.dataset.kind; s.category_id = null; picks(); } });
  $$("[data-day]", sheet).forEach(b => b.onclick = () => form.day.value = b.dataset.day);
  picks();
  onSubmit(form, async v => {
    if (s.kind === "transfer" && !s.to_account_id) throw new Error("Choose the account to move money to.");
    const payload = { ...v, kind: s.kind, account_id: s.account_id, to_account_id: s.to_account_id, category_id: s.category_id };
    await api(t ? "tx/" + t.id : "tx", t ? "PUT" : "POST", payload);
    store.set("account:" + me.id, s.account_id);
    await done(t ? "Changes saved" : "Entry saved");
    if (!t) burst(s.kind, me.currency);
  });
  if (t) deleteButton("Delete entry", () => api("tx/" + t.id, "DELETE"));
  else form.amount.focus();
}

function accountSheet(a) {
  openSheet(a ? "Edit account" : "New account", `<form>
    ${field("Account name", "name", `required maxlength="30" value="${esc(a?.name || "")}"`)}
    ${field("Starting balance", "opening", `inputmode="decimal" value="${a?.opening || 0}"`)}
    ${submit(a ? "Save changes" : "Add account")}</form>`);
  onSubmit($("form", sheet), async v => { await api(a ? "accounts/" + a.id : "accounts", a ? "PUT" : "POST", v); await done(a ? "Changes saved" : "Account added"); });
  if (a) deleteButton("Delete account", () => api("accounts/" + a.id, "DELETE"));
}

function categorySheet(c) {
  let chosen = c ? catIcon(c.icon) : "box";
  openSheet(c ? "Edit category" : "New category", `<form>
    ${c ? "" : '<label for="f_kind">Used for</label><select id="f_kind" name="kind"><option value="expense">Spent</option><option value="income">Earned</option></select>'}
    ${field("Category name", "name", `required maxlength="30" value="${esc(c?.name || "")}"`)}
    <label>Icon</label><div class="icons">${PICKABLE.map(n => `<button type="button" data-icon="${n}" aria-label="${n}" aria-pressed="${n === chosen}">${icon(n)}</button>`).join("")}</div>
    ${field("Monthly limit (0 for none)", "budget", `inputmode="decimal" value="${c?.budget || 0}"`)}
    ${submit(c ? "Save changes" : "Add category")}</form>`);
  $$("[data-icon]", sheet).forEach(b => b.onclick = () => { chosen = b.dataset.icon; $$("[data-icon]", sheet).forEach(x => x.setAttribute("aria-pressed", x === b)); });
  onSubmit($("form", sheet), async v => { await api(c ? "categories/" + c.id : "categories", c ? "PUT" : "POST", { ...v, icon: chosen }); await done(c ? "Changes saved" : "Category added"); });
  if (c) deleteButton("Delete category", () => api("categories/" + c.id, "DELETE"));
}

function newUserSheet() {
  openSheet("Add user", `<form autocomplete="off">
    ${field("Name", "name", 'required maxlength="60"')}
    ${field("Username", "username", 'required autocapitalize="none" maxlength="30"')}
    ${field("Phone number", "phone", 'type="tel" required')}
    ${field("Password (8+ characters)", "password", 'type="password" autocomplete="new-password" minlength="8" required')}
    ${submit("Add user")}</form>`);
  onSubmit($("form", sheet), async v => { await api("users", "POST", v); await done("User added"); });
}

function userSheet(u) {
  if (u.id === me.id) return toast("This is your account");
  openSheet(esc(u.name), `<p class="muted">${esc(u.username)}, +${esc(u.phone)}</p><form>
    ${field("Set a new password", "password", 'type="password" autocomplete="new-password" minlength="8" required')}
    ${submit("Reset password")}</form>
    <button type="button" class="btn ghost" id="toggle">${u.active ? "Turn off account" : "Turn on account"}</button>`);
  onSubmit($("form", sheet), async v => { await api("users/" + u.id, "PATCH", v); await done("Password reset"); });
  $("#toggle").onclick = async () => { try { await api("users/" + u.id, "PATCH", { active: !u.active }); await done(u.active ? "Account turned off" : "Account turned on"); } catch (e) { toast(e.message); } };
  deleteButton("Delete user and their data", () => api("users/" + u.id, "DELETE"));
}

/* ---------- start ---------- */
(async () => {
  theme(store.get("theme") || "emerald", store.get("mode") || "auto");
  rain("₹");
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => { });
  try {
    if (store.get("known")) get(summaryPath()).catch(() => { }); // fetched alongside, ready for the first screen
    const [c, u] = await Promise.all([api("config"), api("me").catch(() => null)]);
    cfg = c;
    u ? enter(u) : showAuth();
  } catch (e) {
    app.innerHTML = `<div class="empty">${esc(e.message)}<button class="btn" id="retry">Try again</button></div>`;
    $("#retry").onclick = () => location.reload();
  }
})();
