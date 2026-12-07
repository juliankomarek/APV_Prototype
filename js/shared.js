const SEQ_RAMP = ["#cce3fd", "#b6d5f8", "#9dc8f7", "#84b9f3", "#6aabf1", "#519ced", "#338ced", "#257de0", "#2370cd", "#1b64be", "#1757ac", "#0f4a96", "#0e3d7e"];
const DENSITY_RAMP = ["#f1f1ef", "#dededb", "#c8c8c4", "#b0b0ab", "#979792", "#7e7e79", "#666661", "#4f4f4b", "#3a3a37", "#262624"];
const SESSION_RAMP =["#a5d8ff", "#74c0fc", "#4dabf7", "#339af0", "#4c6ef5", "#5c5fd6", "#6741d9", "#5f3dc4", "#4b2a9e"];
const CARTO_KEY_STORAGE = "apv.cartoKey";
const SECTIONS_STORAGE = "apv.sections";
const NOTICE_MS = 6000;
const HOLLOW_SWATCH = "<span class=\"sw hollow\"></span>";

const $ = (id) => document.getElementById(id);

let noticeTimer = 0;

function showNotice(text) {
  if (!text) return;
  const el = $("notice");
  el.textContent = text;
  el.classList.add("on");
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => el.classList.remove("on"), NOTICE_MS);
}

function readSections() {
  try {
    return JSON.parse(localStorage.getItem(SECTIONS_STORAGE)) || {};
  } catch {
    return {};
  }
}

function rememberSections() {
  const stored = readSections();
  document.querySelectorAll("details.sec[data-sec]").forEach((el) => {
    if (el.dataset.sec in stored) el.open = stored[el.dataset.sec];
    el.addEventListener("toggle", () => {
      stored[el.dataset.sec] = el.open;
      localStorage.setItem(SECTIONS_STORAGE, JSON.stringify(stored));
    });
  });
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;"})[c]);
const plural = (n, one, many = `${one}s`) => (n === 1 ? one : many);

const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

const rampRgb = (t, from = 0, to = SEQ_RAMP.length - 1, ramp = SEQ_RAMP) => {
  const pos = from + Math.max(0, Math.min(1, t)) * (to - from);
  const i = Math.min(Math.floor(pos), ramp.length - 2);
  const f = pos - i;
  const a = hexToRgb(ramp[i]);
  const b = hexToRgb(ramp[i + 1]);
  return a.map((v, k) => Math.round(v + (b[k] - v) * f));
};
const rampCss = (t, from, to, ramp) => `rgb(${rampRgb(t, from, to, ramp).join(",")})`;

const densityRgb = (t) => rampRgb(t, 1, DENSITY_RAMP.length - 1, DENSITY_RAMP);
const densityCss = (t) => rampCss(t, 1, DENSITY_RAMP.length - 1, DENSITY_RAMP);
const sessionCss = (site, si) => rampCss(site.sessions.length > 1 ? si / (site.sessions.length - 1) : 0, 0, SESSION_RAMP.length - 1, SESSION_RAMP);
const clusterCss = (label, palette) => (label < 0 ? palette.noise : label < 8 ? palette.series[label] : palette.other);

const swatch = (css) => `<span class="sw" style="background:${css}"></span>`;
const legendKey = (html) => `<span class="key">${html}</span>`;

function rampKey(low, colors, high) {
  const cells = colors.map((css) => `<i style="background:${css}"></i>`).join("");
  return legendKey(`${low}<span class="ramp">${cells}</span>${high}`);
}

const densityRampKey = (high) => rampKey("Low", Array.from({length: 8}, (_, i) => densityCss(i / 7)), high);
const sessionRampKey = (site, text) => rampKey("S1", site.sessions.map((s, i) => sessionCss(site, i)), `S${site.sessions.length}, ${text}`);

const cartoKey = () => localStorage.getItem(CARTO_KEY_STORAGE) || "";
const withCartoKey = (url) => `${url}?key=${encodeURIComponent(cartoKey())}`;

function basemapSelect(select, defs, selected) {
  select.innerHTML = Object.entries(defs)
    .map(([k, d]) => `<option value="${k}"${k === selected ? " selected" : ""}>${d.label}${d.keyed && !cartoKey() ? " (needs key)" : ""}</option>`)
    .join("");
}

function cartoKeyField(input, onChange) {
  input.value = cartoKey();
  input.addEventListener("change", () => {
    const key = input.value.trim();
    if (key) localStorage.setItem(CARTO_KEY_STORAGE, key);
    else localStorage.removeItem(CARTO_KEY_STORAGE);
    onChange();
  });
}

const onCheck = (id, handler) => $(id).addEventListener("change", (e) => handler(e.target.checked));

function segmented(el, options, get, set) {
  el.innerHTML = "";
  options.forEach(([value, label]) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.setAttribute("aria-pressed", String(get() === value));
    b.addEventListener("click", () => {
      set(value);
      el.querySelectorAll("button").forEach((x, i) => x.setAttribute("aria-pressed", String(options[i][0] === get())));
    });
    el.append(b);
  });
}

const siteSwitch = (el, get, set) => segmented(el, SITES.map((s) => [s.id, `${s.name} ${s.date.slice(5)}`]), get, set);

function paramControl(container, def, get, set, live = true) {
  const wrap = document.createElement("label");
  wrap.className = "param";
  container.append(wrap);
  if (def.options) {
    const sel = document.createElement("select");
    sel.innerHTML = def.options.map(([v, l]) => `<option value="${v}"${v === get() ? " selected" : ""}>${l}</option>`).join("");
    sel.addEventListener("change", () => set(sel.value));
    wrap.append(def.label, sel);
    return;
  }
  const input = Object.assign(document.createElement("input"), {type: "range", min: def.min, max: def.max, step: def.step, value: get()});
  const out = document.createElement("output");
  const show = () => {
    if (def.format) out.textContent = def.format(Number(input.value));
    else out.textContent = def.unit ? `${input.value} ${def.unit}` : input.value;
  };
  show();
  input.addEventListener("input", () => {
    show();
    if (live) set(Number(input.value));
  });
  if (!live) input.addEventListener("change", () => set(Number(input.value)));
  wrap.append(def.label, input, out);
}
