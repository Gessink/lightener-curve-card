/*
 * Lightener Curve Card
 * --------------------
 * Shows how a Lightener light (https://github.com/fredck/lightener) spreads
 * its brightness over the lights it controls: one line per light, with a
 * slider to preview what each light does at a given Lightener level. Admins
 * can edit the points and save them.
 *
 * Lightener keeps the curves in its config entry and does not expose them, so
 * the card reads and writes them through Lightener's own options flow, the
 * same one Settings → Devices → Lightener → Configure runs:
 *   - read: start the flow, step through it and collect each light's
 *     suggested value, then abort before the last step (nothing is saved);
 *   - save: start the flow and submit every step with the new values; the
 *     last step saves the entry and reloads it.
 *
 * type: custom:lightener-curve-card
 * entity: light.living_room
 *
 * https://github.com/Gessink/lightener-curve-card
 */

const VERSION = "0.1.1";

/* ------------------------------------------------------------------ *
 * Texts (the UI is Dutch)
 * ------------------------------------------------------------------ */

const T = {
  subtitle: (n) => (n === 1 ? "Lichtcurve van 1 lamp" : `Lichtcurves van ${n} lampen`),
  subtitleLoading: "Lichtcurves",
  loading: "Curves ophalen…",
  saving: "Opslaan…",
  saved: "Opgeslagen. Lightener is opnieuw geladen.",
  notAdmin: "Alleen een beheerder kan de curves van Lightener lezen en aanpassen.",
  notFound: (id) => `Entiteit ${id} bestaat niet.`,
  notLightener: (id) => `${id} is geen Lightener-lamp.`,
  readFailed: (msg) => `Curves ophalen mislukt: ${msg}`,
  saveFailed: (msg) => `Opslaan mislukt: ${msg}`,
  listChanged: "De lampen van deze Lightener zijn gewijzigd. Vernieuw de kaart en probeer opnieuw.",
  stepMismatch: (expected, got) => `De flow vroeg om "${got}" in plaats van "${expected}". Niets opgeslagen.`,
  previewLabel: "Lightener op",
  now: (pct) => `nu ${pct} %`,
  nowOff: "nu uit",
  off: "Uit",
  on: "Aan",
  onOffTag: "aan/uit",
  unavailable: "niet beschikbaar",
  linear: "volgt de Lightener",
  edit: "Curves bewerken",
  refresh: "Vernieuwen",
  cancel: "Annuleren",
  save: "Opslaan",
  addPoint: "Punt toevoegen",
  removePoint: "Punt verwijderen",
  pointLightener: "Lightener %",
  pointLamp: "Lamp %",
  editHint: "Sleep een punt in de grafiek of pas het getal aan. Tik op de lijn van de gekozen lamp voor een nieuw punt. Tussen de punten loopt de lamp recht op; 0 → 0 en 100 → 100 gelden altijd.",
  noPoints: "Geen punten: de lamp volgt de Lightener één op één.",
  errKeyRange: "Lightener % moet tussen 1 en 100 liggen.",
  errValueRange: "Lamp % moet tussen 0 en 100 liggen.",
  errDuplicate: (x) => `Twee punten op Lightener ${x} %.`,
  errInvalid: (name) => `${name}: controleer de punten.`,
  unsavedChanges: "Niet opgeslagen wijzigingen",
  axisX: "Lightener",
  axisY: "Lamp",
};

/* ------------------------------------------------------------------ *
 * Lightener's brightness math, mirrored from light.py (v2.4.0) so the
 * preview shows exactly what Lightener will send.
 * ------------------------------------------------------------------ */

// Python's round(): halves go to the even neighbour.
function pyRound(x) {
  const f = Math.floor(x);
  const diff = x - f;
  if (Math.abs(diff - 0.5) < 1e-9) return f % 2 === 0 ? f : f + 1;
  return Math.round(x);
}

// homeassistant.util.color.value_to_brightness((1, 100), value)
function pctToBrightness(pct) {
  return Math.ceil((pct * 255) / 100 - 1e-9);
}

// light.turn_on with brightness_pct
function turnOnPctToBrightness(pct) {
  return pyRound((pct * 255) / 100);
}

// What the frontend shows for a brightness: Math.round(b / 255 * 100)
function brightnessToPct(b) {
  return Math.round((b * 100) / 255);
}

// points: [[lightenerPct, lampPct], ...] -> map of 256 Lightener levels to
// lamp levels, like create_brightness_map(prepare_brightness_config(...)).
function brightnessMap(points) {
  const config = {};
  points.forEach(([k, v]) => {
    config[pctToBrightness(k)] = v === 0 ? 0 : pctToBrightness(v);
  });
  config[0] = 0;
  if (config[255] === undefined) config[255] = 255;
  const sorted = Object.keys(config)
    .map(Number)
    .sort((a, b) => a - b)
    .map((k) => [k, config[k]]);

  const map = new Array(256).fill(0);
  for (let i = 1; i < sorted.length; i++) {
    const [start, startValue] = sorted[i - 1];
    const [end, endValue] = sorted[i];
    for (let j = start + 1; j <= end; j++) {
      map[j] = pyRound(startValue + ((j - start) * (endValue - startValue)) / (end - start));
    }
  }
  return map;
}

// Lamp level (0-255) for a Lightener level (0-255).
function lampLevel(lamp, map, lightenerBrightness) {
  const level = map[lightenerBrightness] || 0;
  if (lamp.onoff) return level === 0 ? 0 : 255;
  return level;
}

/* ------------------------------------------------------------------ *
 * Curve text <-> points
 * ------------------------------------------------------------------ */

const LINE_RE = /^\s*(\d+)\s*:\s*(\d+)\s*$/;

function parseCurve(text) {
  const byKey = new Map();
  String(text || "")
    .split(/\r?\n/)
    .forEach((line) => {
      const m = LINE_RE.exec(line);
      if (m) byKey.set(Number(m[1]), Number(m[2]));
    });
  return [...byKey.entries()].sort((a, b) => a[0] - b[0]);
}

function serializeCurve(points) {
  return [...points]
    .sort((a, b) => a[0] - b[0])
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}

function curveSummary(points) {
  if (!points.length) return T.linear;
  return points.map(([k, v]) => `${k} → ${v}`).join(" · ");
}

function validatePoints(points) {
  const seen = new Set();
  for (const [k, v] of points) {
    if (!Number.isInteger(k) || k < 1 || k > 100) return T.errKeyRange;
    if (!Number.isInteger(v) || v < 0 || v > 100) return T.errValueRange;
    if (seen.has(k)) return T.errDuplicate(k);
    seen.add(k);
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * Options flow access (REST, like the frontend's own options flow dialog)
 * ------------------------------------------------------------------ */

const FLOW_PATH = "config/config_entries/options/flow";

function errorMessage(err) {
  if (!err) return "onbekende fout";
  if (typeof err === "string") return err;
  if (err.body && err.body.message) return err.body.message;
  if (err.message) return err.message;
  if (err.error) return err.error;
  return String(err);
}

async function abortFlow(hass, flowId) {
  try {
    await hass.callApi("DELETE", `${FLOW_PATH}/${flowId}`);
  } catch (_err) {
    // The flow may already be gone; nothing to clean up then.
  }
}

async function findConfigEntry(hass, entityId) {
  const entry = await hass.callWS({ type: "config/entity_registry/get", entity_id: entityId });
  if (!entry || entry.platform !== "lightener" || !entry.config_entry_id) {
    throw new Error(T.notLightener(entityId));
  }
  return entry.config_entry_id;
}

function brightnessField(step) {
  return (step.data_schema || []).find((f) => f.name === "brightness");
}

// Returns [{ entity_id, text, light_name }] in Lightener's order.
async function readCurves(hass, entryId) {
  let step = await hass.callApi("POST", FLOW_PATH, { handler: entryId, show_advanced_options: false });
  const flowId = step.flow_id;
  try {
    const field = (step.data_schema || []).find((f) => f.name === "controlled_entities");
    const lights = (field && field.default) || [];
    if (!lights.length) return [];

    step = await hass.callApi("POST", `${FLOW_PATH}/${flowId}`, { controlled_entities: lights });
    const result = [];
    for (let i = 0; i < lights.length; i++) {
      if (step.type !== "form" || step.step_id !== "light_configuration") {
        throw new Error(`onverwachte stap ${step.step_id || step.type}`);
      }
      const f = brightnessField(step);
      const text = (f && f.description && f.description.suggested_value) || "";
      result.push({
        entity_id: lights[i],
        text,
        light_name: step.description_placeholders && step.description_placeholders.light_name,
      });
      // Submitting the last step would save; stop one short of it.
      if (step.last_step || i === lights.length - 1) break;
      step = await hass.callApi("POST", `${FLOW_PATH}/${flowId}`, { brightness: text });
    }
    return result;
  } finally {
    await abortFlow(hass, flowId);
  }
}

// lamps: [{ entity_id, points }] in the order read. The light list itself is
// not changed: the card sends back the list Lightener already has.
async function saveCurves(hass, entryId, lamps) {
  let step = await hass.callApi("POST", FLOW_PATH, { handler: entryId, show_advanced_options: false });
  const flowId = step.flow_id;
  let done = false;
  try {
    const field = (step.data_schema || []).find((f) => f.name === "controlled_entities");
    const lights = (field && field.default) || [];
    const ours = lamps.map((l) => l.entity_id);
    if (lights.length !== ours.length || lights.some((id, i) => id !== ours[i])) {
      throw new Error(T.listChanged);
    }

    step = await hass.callApi("POST", `${FLOW_PATH}/${flowId}`, { controlled_entities: lights });
    for (let i = 0; i < lamps.length; i++) {
      if (step.type !== "form" || step.step_id !== "light_configuration") {
        throw new Error(`onverwachte stap ${step.step_id || step.type}`);
      }
      const expected = lamps[i].light_name;
      const got = step.description_placeholders && step.description_placeholders.light_name;
      if (expected && got && expected !== got) throw new Error(T.stepMismatch(expected, got));

      step = await hass.callApi("POST", `${FLOW_PATH}/${flowId}`, {
        brightness: serializeCurve(lamps[i].points),
      });
      if (step.type === "form" && step.errors && Object.keys(step.errors).length) {
        const entry = step.description_placeholders && step.description_placeholders.error_entry;
        throw new Error(entry ? `ongeldige regel "${entry}"` : Object.values(step.errors).join(", "));
      }
    }
    if (step.type !== "create_entry") throw new Error(`onverwachte stap ${step.step_id || step.type}`);
    done = true;
  } finally {
    if (!done) await abortFlow(hass, flowId);
  }
}

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */

const PALETTE = [
  "var(--lcc-color-1, var(--primary-color))",
  "var(--lcc-color-2, var(--orange-color, #ff9800))",
  "var(--lcc-color-3, var(--teal-color, #009688))",
  "var(--lcc-color-4, var(--pink-color, #e91e63))",
  "var(--lcc-color-5, var(--purple-color, #926bc7))",
  "var(--lcc-color-6, var(--light-green-color, #8bc34a))",
  "var(--lcc-color-7, var(--amber-color, #ffc107))",
  "var(--lcc-color-8, var(--cyan-color, #00bcd4))",
  "var(--lcc-color-9, var(--brown-color, #795548))",
  "var(--lcc-color-10, var(--light-blue-color, #03a9f4))",
];

const BRIGHTNESS_MODES = ["brightness", "color_temp", "hs", "xy", "rgb", "rgbw", "rgbww", "white"];

function isOnOffLight(stateObj) {
  const modes = stateObj && stateObj.attributes && stateObj.attributes.supported_color_modes;
  if (!Array.isArray(modes) || !modes.length) return false;
  return !modes.some((m) => BRIGHTNESS_MODES.includes(m));
}

// Python's State.name: friendly_name, else the object id with spaces.
function stateName(stateObj, entityId) {
  if (stateObj && stateObj.attributes && stateObj.attributes.friendly_name) {
    return stateObj.attributes.friendly_name;
  }
  return entityId.split(".")[1].replace(/_/g, " ");
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

// A short-lived cache so switching dashboard views does not start a new
// options flow each time. Cleared on save and on "refresh".
const CURVE_CACHE = new Map(); // entity_id -> { time, entryId, curves }
const CACHE_MS = 60000;

/* ------------------------------------------------------------------ *
 * The card
 * ------------------------------------------------------------------ */

const CHART_HEIGHT = 190;
const PAD = { left: 34, right: 12, top: 10, bottom: 26 };

class LightenerCurveCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._config = null;
    this._hass = null;
    this._built = false;
    this._status = "idle"; // idle | loading | ready | error | denied
    this._message = null; // { kind: "error" | "info", text }
    this._entryId = null;
    this._lamps = []; // [{ entity_id, light_name, points }]
    this._draft = null; // copy of _lamps while editing
    this._editing = false;
    this._saving = false;
    this._selected = null; // entity_id
    this._preview = null; // Lightener % in the preview slider
    this._chartWidth = 320;
    this._drag = null; // { index }
    this._renderKey = null;
  }

  static getConfigForm() {
    return {
      schema: [
        {
          name: "entity",
          required: true,
          selector: { entity: { filter: { integration: "lightener", domain: "light" } } },
        },
        { name: "name", selector: { text: {} } },
        { name: "icon", selector: { icon: {} } },
      ],
      computeLabel: (schema) =>
        ({ entity: "Lightener-lamp", name: "Naam", icon: "Icoon" })[schema.name] || schema.name,
    };
  }

  static getStubConfig(hass) {
    const id = hass
      ? Object.keys(hass.entities || {}).find(
          (e) => e.startsWith("light.") && hass.entities[e].platform === "lightener"
        )
      : undefined;
    return { type: "custom:lightener-curve-card", entity: id || "light.lightener" };
  }

  setConfig(config) {
    if (!config || typeof config !== "object") throw new Error("Invalid configuration");
    if (!config.entity || !String(config.entity).startsWith("light.")) {
      throw new Error("Set `entity` to a Lightener light");
    }
    const changed = !this._config || this._config.entity !== config.entity;
    this._config = Object.assign({ icon: "mdi:chart-timeline-variant" }, config);
    if (changed) {
      this._status = "idle";
      this._lamps = [];
      this._draft = null;
      this._editing = false;
      this._selected = null;
      this._message = null;
      this._preview = null;
    }
    if (this._built) {
      this._renderAll();
      this._maybeLoad();
    }
  }

  getCardSize() {
    return 6 + Math.ceil((this._lamps.length || 2) / 2);
  }

  getGridOptions() {
    return { columns: 12, min_columns: 6 };
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._config) return;
    if (!this._built) this._build();
    this._maybeLoad();
    // Names and the "now" label follow the states; skip while dragging, and
    // when none of the lights involved changed.
    const key = this._statesKey();
    if (!this._drag && key !== this._renderKey) {
      this._renderKey = key;
      this._renderLive();
    }
  }

  _statesKey() {
    const ids = [this._config.entity, ...this._lamps.map((l) => l.entity_id)];
    return ids
      .map((id) => {
        const s = this._hass.states[id];
        return s ? `${s.state}|${s.attributes.brightness}|${s.attributes.friendly_name}` : "-";
      })
      .join(";");
  }

  get hass() {
    return this._hass;
  }

  connectedCallback() {
    if (this._built && this._chartBox && !this._resizeObserver) this._observeSize();
  }

  disconnectedCallback() {
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
  }

  /* -------------------- data -------------------- */

  _isAdmin() {
    return !!(this._hass && this._hass.user && this._hass.user.is_admin);
  }

  _maybeLoad() {
    if (this._status !== "idle" || !this._hass || !this._config) return;
    const entityId = this._config.entity;
    if (!this._hass.states[entityId]) {
      this._status = "error";
      this._message = { kind: "error", text: T.notFound(entityId) };
      this._renderAll();
      return;
    }
    if (!this._isAdmin()) {
      this._status = "denied";
      this._renderAll();
      return;
    }
    this._load(false);
  }

  async _load(force) {
    const entityId = this._config.entity;
    this._status = "loading";
    if (!force) this._message = null;
    this._renderAll();
    try {
      const cached = CURVE_CACHE.get(entityId);
      let entryId;
      let curves;
      if (!force && cached && Date.now() - cached.time < CACHE_MS) {
        ({ entryId, curves } = cached);
      } else {
        entryId = await findConfigEntry(this._hass, entityId);
        curves = await readCurves(this._hass, entryId);
        CURVE_CACHE.set(entityId, { time: Date.now(), entryId, curves });
      }
      if (!this._config || this._config.entity !== entityId) return;
      this._entryId = entryId;
      this._lamps = curves.map((c) => ({
        entity_id: c.entity_id,
        light_name: c.light_name,
        points: parseCurve(c.text),
      }));
      if (!this._lamps.some((l) => l.entity_id === this._selected)) this._selected = null;
      this._status = "ready";
    } catch (err) {
      this._status = "error";
      this._message = { kind: "error", text: T.readFailed(errorMessage(err)) };
    }
    this._renderAll();
  }

  _currentLamps() {
    return this._editing && this._draft ? this._draft : this._lamps;
  }

  _isDirty() {
    if (!this._draft) return false;
    return this._draft.some(
      (l, i) => serializeCurve(l.points) !== serializeCurve(this._lamps[i].points)
    );
  }

  _lampInfo(lamp) {
    const stateObj = this._hass && this._hass.states[lamp.entity_id];
    return {
      name: stateObj ? stateName(stateObj, lamp.entity_id) : lamp.light_name || lamp.entity_id,
      onoff: isOnOffLight(stateObj),
      unavailable: !stateObj || stateObj.state === "unavailable",
    };
  }

  _lightenerPct() {
    const stateObj = this._hass && this._hass.states[this._config.entity];
    if (!stateObj || stateObj.state !== "on") return null;
    const b = stateObj.attributes.brightness;
    return typeof b === "number" ? brightnessToPct(b) : 100;
  }

  _previewPct() {
    if (this._preview === null) {
      const now = this._lightenerPct();
      this._preview = now === null ? 50 : now;
    }
    return this._preview;
  }

  /* -------------------- DOM skeleton -------------------- */

  _build() {
    const root = this.shadowRoot;
    root.innerHTML = `
      <style>${STYLES}</style>
      <ha-card>
        <div class="header">
          <div class="badge"><ha-icon></ha-icon></div>
          <div class="titles">
            <div class="title"></div>
            <div class="subtitle"></div>
          </div>
          <div class="actions">
            <button class="icon-btn refresh" type="button"><ha-icon icon="mdi:refresh"></ha-icon></button>
            <button class="icon-btn edit" type="button"><ha-icon icon="mdi:pencil"></ha-icon></button>
          </div>
        </div>
        <div class="body"></div>
      </ha-card>
    `;
    this._els = {
      icon: root.querySelector(".badge ha-icon"),
      title: root.querySelector(".title"),
      subtitle: root.querySelector(".subtitle"),
      refresh: root.querySelector(".refresh"),
      edit: root.querySelector(".edit"),
      body: root.querySelector(".body"),
    };
    this._els.refresh.title = T.refresh;
    this._els.refresh.setAttribute("aria-label", T.refresh);
    this._els.edit.title = T.edit;
    this._els.edit.setAttribute("aria-label", T.edit);

    this._els.refresh.addEventListener("click", () => {
      if (this._status === "loading" || this._saving) return;
      if (this._editing && this._isDirty()) return;
      CURVE_CACHE.delete(this._config.entity);
      this._editing = false;
      this._draft = null;
      this._message = null;
      this._load(true);
    });
    this._els.edit.addEventListener("click", () => {
      if (this._status !== "ready" || this._saving) return;
      if (this._editing) this._cancelEdit();
      else this._startEdit();
    });

    this._built = true;
    this._renderAll();
  }

  _observeSize() {
    if (!window.ResizeObserver || !this._chartBox) return;
    this._resizeObserver = new ResizeObserver((entries) => {
      const width = Math.round(entries[0].contentRect.width);
      if (width > 0 && Math.abs(width - this._chartWidth) >= 1) {
        this._chartWidth = width;
        this._renderChart();
      }
    });
    this._resizeObserver.observe(this._chartBox);
  }

  /* -------------------- rendering -------------------- */

  _renderHeader() {
    const stateObj = this._hass && this._hass.states[this._config.entity];
    this._els.icon.setAttribute("icon", this._config.icon);
    this._els.title.textContent =
      this._config.name || (stateObj ? stateName(stateObj, this._config.entity) : this._config.entity);
    this._els.subtitle.textContent =
      this._status === "ready" ? T.subtitle(this._lamps.length) : T.subtitleLoading;
    const canAct = this._status === "ready" || this._status === "error";
    this._els.refresh.hidden = this._status === "denied" || this._status === "idle";
    this._els.refresh.disabled = !canAct || this._saving || (this._editing && this._isDirty());
    this._els.edit.hidden = this._status !== "ready";
    this._els.edit.disabled = this._saving;
    this._els.edit.classList.toggle("active", this._editing);
    this._els.edit.querySelector("ha-icon").setAttribute("icon", this._editing ? "mdi:pencil-off" : "mdi:pencil");
  }

  // Full render: structure changes (load, edit mode, selection, add/remove).
  _renderAll() {
    if (!this._built) return;
    this._renderHeader();
    const body = this._els.body;
    this._chartBox = null;
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }

    if (this._status === "denied") {
      body.innerHTML = `<div class="notice"><ha-icon icon="mdi:shield-lock-outline"></ha-icon><span>${escapeHtml(T.notAdmin)}</span></div>`;
      return;
    }
    if (this._status === "loading" || this._status === "idle") {
      body.innerHTML = `<div class="notice muted"><ha-icon icon="mdi:timer-sand"></ha-icon><span>${escapeHtml(T.loading)}</span></div>`;
      return;
    }
    if (this._status === "error") {
      body.innerHTML = this._messageHtml();
      return;
    }

    const lamps = this._currentLamps();
    if (this._editing && !this._selected && lamps.length) this._selected = lamps[0].entity_id;

    body.innerHTML = `
      <div class="chart"><svg></svg></div>
      <div class="preview">
        <label class="preview-label" for="preview">${escapeHtml(T.previewLabel)}</label>
        <input id="preview" class="slider" type="range" min="0" max="100" step="1">
        <span class="preview-value"></span>
        <span class="preview-now"></span>
      </div>
      <div class="lamps"></div>
      ${this._editing ? `<div class="hint">${escapeHtml(T.editHint)}</div>` : ""}
      <div class="message-slot">${this._message ? this._messageHtml() : ""}</div>
      ${
        this._editing
          ? `<div class="footer">
               <span class="dirty"></span>
               <button class="btn ghost cancel" type="button">${escapeHtml(T.cancel)}</button>
               <button class="btn primary save" type="button">${escapeHtml(T.save)}</button>
             </div>`
          : ""
      }
    `;

    this._chartBox = body.querySelector(".chart");
    this._svg = body.querySelector("svg");
    this._slider = body.querySelector(".slider");
    this._chartWidth = this._chartBox.clientWidth || this._chartWidth;
    this._observeSize();

    this._slider.value = String(this._previewPct());
    this._slider.addEventListener("input", () => {
      this._preview = Number(this._slider.value);
      this._renderLive();
    });

    this._svg.addEventListener("pointerdown", (ev) => this._onPointerDown(ev));
    this._svg.addEventListener("pointermove", (ev) => this._onPointerMove(ev));
    this._svg.addEventListener("pointerup", (ev) => this._onPointerUp(ev));
    this._svg.addEventListener("pointercancel", (ev) => this._onPointerUp(ev));

    if (this._editing) {
      body.querySelector(".cancel").addEventListener("click", () => this._cancelEdit());
      body.querySelector(".save").addEventListener("click", () => this._save());
    }

    this._renderLamps();
    this._renderLive();
  }

  _messageHtml() {
    const m = this._message;
    if (!m) return "";
    const icon = m.kind === "error" ? "mdi:alert-circle-outline" : "mdi:check-circle-outline";
    return `<div class="notice ${m.kind}"><ha-icon icon="${icon}"></ha-icon><span>${escapeHtml(m.text)}</span></div>`;
  }

  // The lamp rows. In edit mode the selected one carries its point editor.
  _renderLamps() {
    const container = this._els.body.querySelector(".lamps");
    if (!container) return;
    const lamps = this._currentLamps();
    container.innerHTML = lamps
      .map((lamp, i) => {
        const info = this._lampInfo(lamp);
        const selected = lamp.entity_id === this._selected;
        return `
          <div class="lamp ${selected ? "selected" : ""}" data-index="${i}" style="--lamp-color:${PALETTE[i % PALETTE.length]}">
            <div class="lamp-row" role="button" tabindex="0" aria-pressed="${selected}">
              <span class="swatch"></span>
              <div class="lamp-text">
                <div class="lamp-name">${escapeHtml(info.name)}${info.unavailable ? `<span class="tag warn">${escapeHtml(T.unavailable)}</span>` : ""}</div>
                <div class="lamp-curve"></div>
              </div>
              <div class="meter"><div class="meter-fill"></div></div>
              <span class="lamp-value"></span>
            </div>
            ${this._editing && selected ? this._editorHtml(lamp) : ""}
          </div>`;
      })
      .join("");

    container.querySelectorAll(".lamp-row").forEach((row) => {
      const index = Number(row.parentElement.dataset.index);
      const select = () => {
        const id = lamps[index].entity_id;
        if (this._editing) {
          if (this._selected === id) return;
          this._selected = id;
        } else {
          this._selected = this._selected === id ? null : id;
        }
        this._renderLamps();
        this._renderLive();
      };
      row.addEventListener("click", select);
      row.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          select();
        }
      });
    });

    if (this._editing) this._bindEditor(container);
  }

  _editorHtml(lamp) {
    const rows = lamp.points
      .map(
        ([k, v], i) => `
        <div class="point" data-point="${i}">
          <input class="num key" type="number" inputmode="numeric" min="1" max="100" step="1" value="${k}" aria-label="${escapeHtml(T.pointLightener)}">
          <ha-icon class="arrow" icon="mdi:arrow-right"></ha-icon>
          <input class="num value" type="number" inputmode="numeric" min="0" max="100" step="1" value="${v}" aria-label="${escapeHtml(T.pointLamp)}">
          <button class="icon-btn small remove" type="button" title="${escapeHtml(T.removePoint)}" aria-label="${escapeHtml(T.removePoint)}"><ha-icon icon="mdi:close"></ha-icon></button>
        </div>`
      )
      .join("");
    return `
      <div class="editor">
        <div class="editor-head">
          <span>${escapeHtml(T.pointLightener)}</span><span></span><span>${escapeHtml(T.pointLamp)}</span><span></span>
        </div>
        ${rows || `<div class="empty">${escapeHtml(T.noPoints)}</div>`}
        <div class="editor-error"></div>
        <button class="btn ghost add" type="button"><ha-icon icon="mdi:plus"></ha-icon>${escapeHtml(T.addPoint)}</button>
      </div>`;
  }

  _selectedDraftLamp() {
    if (!this._draft) return null;
    return this._draft.find((l) => l.entity_id === this._selected) || null;
  }

  _bindEditor(container) {
    const editor = container.querySelector(".editor");
    if (!editor) return;
    const lamp = this._selectedDraftLamp();

    editor.querySelectorAll(".point").forEach((row) => {
      const i = Number(row.dataset.point);
      const keyInput = row.querySelector(".key");
      const valueInput = row.querySelector(".value");
      const update = () => {
        const k = keyInput.value === "" ? NaN : Number(keyInput.value);
        const v = valueInput.value === "" ? NaN : Number(valueInput.value);
        lamp.points[i] = [k, v];
        this._renderLive();
      };
      keyInput.addEventListener("input", update);
      valueInput.addEventListener("input", update);
      // Keep the list in order once a field is left.
      const settle = () => {
        if (lamp.points.every(([k, v]) => Number.isInteger(k) && Number.isInteger(v))) {
          const before = JSON.stringify(lamp.points);
          lamp.points.sort((a, b) => a[0] - b[0]);
          if (JSON.stringify(lamp.points) !== before) this._renderLamps();
        }
      };
      keyInput.addEventListener("change", settle);
      row.querySelector(".remove").addEventListener("click", () => {
        lamp.points.splice(i, 1);
        this._renderLamps();
        this._renderLive();
      });
    });

    editor.querySelector(".add").addEventListener("click", () => {
      lamp.points.push(this._suggestPoint(lamp));
      lamp.points.sort((a, b) => a[0] - b[0]);
      this._renderLamps();
      this._renderLive();
    });
  }

  // A new point goes in the widest gap, on the current curve, so adding it
  // does not change anything until it is moved.
  _suggestPoint(lamp) {
    const keys = [0, ...lamp.points.map((p) => p[0]).filter(Number.isInteger), 100].sort((a, b) => a - b);
    let best = [keys[0], keys[1]];
    for (let i = 2; i < keys.length; i++) {
      if (keys[i] - keys[i - 1] > best[1] - best[0]) best = [keys[i - 1], keys[i]];
    }
    let k = Math.round((best[0] + best[1]) / 2);
    if (k < 1) k = 1;
    if (keys.includes(k)) k = keys.includes(100) ? 99 : 100;
    return [k, Math.round(this._curvePct(lamp.points, k))];
  }

  // The configured line in percent (what the chart draws for a dimmer).
  _curvePct(points, x) {
    const pts = [[0, 0], ...points.filter(([k, v]) => Number.isFinite(k) && Number.isFinite(v)), [100, 100]];
    const byKey = new Map();
    pts.forEach(([k, v]) => byKey.set(k, v));
    if (points.some(([k]) => k === 100)) byKey.set(100, points.find(([k]) => k === 100)[1]);
    const sorted = [...byKey.entries()].sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < sorted.length; i++) {
      const [x0, y0] = sorted[i - 1];
      const [x1, y1] = sorted[i];
      if (x <= x1) return x1 === x0 ? y1 : y0 + ((x - x0) * (y1 - y0)) / (x1 - x0);
    }
    return sorted[sorted.length - 1][1];
  }

  // Everything that changes with the slider, a typed value or a state:
  // chart, values per lamp, the "now" label, validation and the footer.
  _renderLive() {
    if (!this._built) return;
    this._renderHeader();
    if (this._status !== "ready" || !this._slider) return;

    const pct = this._previewPct();
    const lightenerB = turnOnPctToBrightness(pct);
    const root = this._els.body;
    root.querySelector(".preview-value").textContent = `${pct} %`;
    const now = this._lightenerPct();
    root.querySelector(".preview-now").textContent = now === null ? T.nowOff : T.now(now);
    if (Number(this._slider.value) !== pct) this._slider.value = String(pct);

    const lamps = this._currentLamps();
    lamps.forEach((lamp, i) => {
      const el = root.querySelector(`.lamp[data-index="${i}"]`);
      if (!el) return;
      const info = this._lampInfo(lamp);
      const valid = !validatePoints(lamp.points);
      let label = "–";
      let fill = 0;
      if (valid) {
        const level = lampLevel(info, brightnessMap(lamp.points), lightenerB);
        fill = level / 255;
        if (level === 0) label = T.off;
        else if (info.onoff) label = T.on;
        else label = `${brightnessToPct(level)} %`;
      }
      el.querySelector(".meter-fill").style.width = `${(fill * 100).toFixed(1)}%`;
      el.querySelector(".lamp-value").textContent = label;
      el.classList.toggle("is-off", valid && fill === 0);
      // On a phone the name is cut short, so the on/off hint lives here.
      const summary = curveSummary(lamp.points.filter(([k, v]) => Number.isFinite(k) && Number.isFinite(v)));
      el.querySelector(".lamp-curve").textContent = info.onoff ? `${T.onOffTag} · ${summary}` : summary;
    });

    if (this._editing) {
      const lamp = this._selectedDraftLamp();
      const errorEl = root.querySelector(".editor-error");
      if (lamp && errorEl) errorEl.textContent = validatePoints(lamp.points) || "";
      const dirty = this._isDirty();
      const invalid = this._draft.some((l) => validatePoints(l.points));
      root.querySelector(".dirty").textContent = dirty ? T.unsavedChanges : "";
      const save = root.querySelector(".save");
      save.disabled = this._saving || !dirty || invalid;
      save.textContent = this._saving ? T.saving : T.save;
      root.querySelector(".cancel").disabled = this._saving;
    }

    this._renderChart();
  }

  _x(pct) {
    const w = this._chartWidth - PAD.left - PAD.right;
    return PAD.left + (pct / 100) * w;
  }

  _y(pct) {
    const h = CHART_HEIGHT - PAD.top - PAD.bottom;
    return PAD.top + (1 - pct / 100) * h;
  }

  _renderChart() {
    if (!this._svg || this._status !== "ready") return;
    const width = this._chartWidth;
    const svg = this._svg;
    // Only the viewBox follows the measured width; the size itself comes
    // from CSS, so the chart never pushes the card wider than its column.
    svg.setAttribute("viewBox", `0 0 ${width} ${CHART_HEIGHT}`);
    svg.setAttribute("preserveAspectRatio", "none");

    const parts = [];
    // Grid and axis labels
    [0, 25, 50, 75, 100].forEach((v) => {
      const y = this._y(v).toFixed(1);
      const x = this._x(v).toFixed(1);
      parts.push(`<line class="grid" x1="${this._x(0)}" x2="${this._x(100)}" y1="${y}" y2="${y}"/>`);
      parts.push(`<line class="grid" x1="${x}" x2="${x}" y1="${this._y(0)}" y2="${this._y(100)}"/>`);
      parts.push(`<text class="axis" x="${PAD.left - 6}" y="${y}" text-anchor="end" dominant-baseline="middle">${v}</text>`);
      parts.push(`<text class="axis" x="${x}" y="${CHART_HEIGHT - 8}" text-anchor="middle">${v}</text>`);
    });
    // The top-left corner stays free: every curve starts at 0 → 0.
    parts.push(`<text class="axis-title" x="${this._x(0) + 6}" y="${this._y(100) + 14}">${escapeHtml(T.axisY)} % ↑</text>`);
    parts.push(`<text class="axis-title" x="${this._x(100) - 4}" y="${this._y(0) - 6}" text-anchor="end">${escapeHtml(T.axisX)} % →</text>`);

    const pct = this._previewPct();
    const lightenerB = turnOnPctToBrightness(pct);
    const lamps = this._currentLamps();
    const focus = this._selected;

    // Lines; the selected one is drawn last so it sits on top.
    const order = lamps.map((_, i) => i).sort((a, b) => {
      const fa = lamps[a].entity_id === focus ? 1 : 0;
      const fb = lamps[b].entity_id === focus ? 1 : 0;
      return fa - fb;
    });
    // Paths first, so lamps with the same curve can share one striped line
    // instead of hiding each other.
    const drawn = lamps.map((lamp) => {
      if (validatePoints(lamp.points)) return null;
      const info = this._lampInfo(lamp);
      const map = brightnessMap(lamp.points);
      let path;
      if (info.onoff) {
        // Off until the first Lightener level that gives a non-zero level.
        let first = map.findIndex((v, b) => b > 0 && v > 0);
        if (first < 0) first = 255;
        const xOn = (first * 100) / 255;
        path = `M${this._x(0).toFixed(1)},${this._y(0).toFixed(1)} H${this._x(xOn).toFixed(1)} V${this._y(100).toFixed(1)} H${this._x(100).toFixed(1)}`;
      } else {
        const pts = [[0, 0], ...lamp.points];
        if (!lamp.points.some(([k]) => k === 100)) pts.push([100, 100]);
        path = pts.map(([k, v], n) => `${n ? "L" : "M"}${this._x(k).toFixed(1)},${this._y(v).toFixed(1)}`).join(" ");
      }
      return { info, map, path };
    });
    const groups = new Map(); // path -> lamp indices
    drawn.forEach((d, i) => {
      if (!d) return;
      if (!groups.has(d.path)) groups.set(d.path, []);
      groups.get(d.path).push(i);
    });
    const DASH = 7;

    const markers = [];
    order.forEach((i) => {
      const lamp = lamps[i];
      const d = drawn[i];
      if (!d) return;
      const { info, map, path } = d;
      const color = PALETTE[i % PALETTE.length];
      const isFocus = lamp.entity_id === focus;
      const dim = focus && !isFocus ? " dim" : "";
      const group = groups.get(path);
      let dash = "";
      if (group.length > 1 && !isFocus) {
        const pos = group.indexOf(i);
        dash = `;stroke-dasharray:${DASH} ${DASH * (group.length - 1)};stroke-dashoffset:${-DASH * pos};stroke-linecap:butt`;
      }
      parts.push(`<path class="curve${dim}${isFocus ? " focus" : ""}" style="stroke:${color}${dash}" d="${path}"/>`);

      // In edit mode a tap on the selected line adds a point there; a wide
      // invisible stroke makes the line easy to hit.
      if (this._editing && isFocus) {
        parts.push(`<path class="line-hit" data-lamp="${i}" d="${path}"/>`);
      }
      // Points: every lamp's in edit mode (grabbing one selects its lamp),
      // otherwise only the highlighted lamp's, or all when none is.
      if (this._editing || isFocus || !focus) {
        lamp.points.forEach(([k, v], n) => {
          const cx = this._x(k).toFixed(1);
          const cy = this._y(v).toFixed(1);
          const big = this._editing && isFocus;
          parts.push(
            `<circle class="pt${big ? " drag" : ""}${dim}" style="fill:${color}" cx="${cx}" cy="${cy}" r="${big ? 6 : this._editing ? 4 : 3}"/>`
          );
          if (this._editing) {
            parts.push(`<circle class="hit" data-lamp="${i}" data-point="${n}" cx="${cx}" cy="${cy}" r="${isFocus ? 16 : 10}"/>`);
          }
        });
      }

      const level = lampLevel(info, map, lightenerB);
      markers.push(
        `<circle class="marker${dim}" style="stroke:${color}" cx="${this._x(pct).toFixed(1)}" cy="${this._y((level * 100) / 255).toFixed(1)}" r="4"/>`
      );
    });

    parts.push(`<line class="cursor" x1="${this._x(pct).toFixed(1)}" x2="${this._x(pct).toFixed(1)}" y1="${this._y(100)}" y2="${this._y(0)}"/>`);
    parts.push(...markers);
    svg.innerHTML = parts.join("");
    svg.classList.toggle("editing", this._editing);
  }

  /* -------------------- dragging points -------------------- */

  _eventPct(ev) {
    const rect = this._svg.getBoundingClientRect();
    const scale = rect.width ? this._chartWidth / rect.width : 1;
    const px = (ev.clientX - rect.left) * scale;
    const py = (ev.clientY - rect.top) * (rect.height ? CHART_HEIGHT / rect.height : 1);
    const w = this._chartWidth - PAD.left - PAD.right;
    const h = CHART_HEIGHT - PAD.top - PAD.bottom;
    return {
      x: ((px - PAD.left) / w) * 100,
      y: (1 - (py - PAD.top) / h) * 100,
    };
  }

  _onPointerDown(ev) {
    if (!this._editing || this._saving) return;
    const target = ev.target;
    if (!target || target.dataset.lamp === undefined) return;
    const lamp = this._draft[Number(target.dataset.lamp)];
    if (!lamp || validatePoints(lamp.points)) return;

    let point;
    if (target.dataset.point !== undefined) {
      point = lamp.points[Number(target.dataset.point)];
    } else {
      // A tap on the line: a new point on the curve under the pointer.
      const k = clamp(Math.round(this._eventPct(ev).x), 1, 100);
      if (lamp.points.some(([x]) => x === k)) return;
      point = [k, Math.round(this._curvePct(lamp.points, k))];
      lamp.points.push(point);
    }
    lamp.points.sort((a, b) => a[0] - b[0]);
    // Selecting another lamp, a new point or a re-sorted list all change
    // the editor rows, which must match the list while dragging.
    this._selected = lamp.entity_id;
    this._renderLamps();
    this._drag = { index: lamp.points.indexOf(point), lamp };
    this._renderLive();
    this._svg.setPointerCapture(ev.pointerId);
    ev.preventDefault();
  }

  _onPointerMove(ev) {
    if (!this._drag) return;
    const { index, lamp } = this._drag;
    const { x, y } = this._eventPct(ev);
    const prev = index > 0 ? lamp.points[index - 1][0] + 1 : 1;
    const next = index < lamp.points.length - 1 ? lamp.points[index + 1][0] - 1 : 100;
    const k = clamp(Math.round(x), prev, Math.max(prev, next));
    const v = clamp(Math.round(y), 0, 100);
    lamp.points[index] = [k, v];
    const row = this._els.body.querySelector(`.point[data-point="${index}"]`);
    if (row) {
      row.querySelector(".key").value = String(k);
      row.querySelector(".value").value = String(v);
    }
    this._renderLive();
  }

  _onPointerUp(ev) {
    if (!this._drag) return;
    this._drag = null;
    try {
      this._svg.releasePointerCapture(ev.pointerId);
    } catch (_err) {
      // Already released.
    }
    this._renderLive();
  }

  /* -------------------- edit / save -------------------- */

  _startEdit() {
    this._draft = this._lamps.map((l) => ({ ...l, points: l.points.map((p) => [...p]) }));
    this._editing = true;
    this._message = null;
    this._renderAll();
  }

  _cancelEdit() {
    this._draft = null;
    this._editing = false;
    this._message = null;
    this._renderAll();
  }

  async _save() {
    if (!this._draft || this._saving) return;
    const invalid = this._draft.find((l) => validatePoints(l.points));
    if (invalid) {
      this._message = { kind: "error", text: T.errInvalid(this._lampInfo(invalid).name) };
      this._renderAll();
      return;
    }
    this._saving = true;
    this._message = null;
    this._renderLive();
    const entityId = this._config.entity;
    const draft = this._draft.map((l) => ({ ...l, points: [...l.points].sort((a, b) => a[0] - b[0]) }));
    try {
      await saveCurves(this._hass, this._entryId, draft);
      CURVE_CACHE.delete(entityId);
      this._saving = false;
      this._editing = false;
      this._draft = null;
      // Read back what Lightener stored rather than trusting the draft.
      await this._load(true);
      if (this._status === "ready") this._message = { kind: "info", text: T.saved };
      this._renderAll();
    } catch (err) {
      this._saving = false;
      this._message = { kind: "error", text: T.saveFailed(errorMessage(err)) };
      this._renderAll();
    }
  }
}

const STYLES = `
  :host { display: block; }
  ha-card { overflow: hidden; height: 100%; }

  .header {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 14px 12px 6px 16px;
  }
  .badge {
    display: inline-flex;
    flex: 0 0 auto;
    align-items: center;
    justify-content: center;
    width: 30px;
    height: 30px;
    border-radius: 9px;
    background: color-mix(in srgb, var(--primary-color) 12%, transparent);
    color: var(--primary-color);
    --mdc-icon-size: 17px;
  }
  .titles { flex: 1; min-width: 0; }
  .title {
    font-size: 16px;
    font-weight: 600;
    letter-spacing: -0.1px;
    color: var(--primary-text-color);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .subtitle { font-size: 12px; color: var(--secondary-text-color); }
  .actions { display: flex; gap: 4px; }

  .icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 34px;
    height: 34px;
    padding: 0;
    border: none;
    border-radius: 10px;
    background: transparent;
    color: var(--secondary-text-color);
    cursor: pointer;
    --mdc-icon-size: 20px;
  }
  .icon-btn:hover:not(:disabled) { background: var(--secondary-background-color, rgba(0, 0, 0, 0.05)); }
  .icon-btn:focus-visible { outline: 2px solid var(--primary-color); outline-offset: 1px; }
  .icon-btn:disabled { opacity: 0.4; cursor: default; }
  .icon-btn.active {
    background: color-mix(in srgb, var(--primary-color) 14%, transparent);
    color: var(--primary-color);
  }
  .icon-btn.small { width: 28px; height: 28px; border-radius: 8px; --mdc-icon-size: 16px; }
  [hidden] { display: none !important; }

  .body { padding: 0 16px 14px; container: lcc-body / inline-size; }
  /* On a phone the names need the room more than the bars do. */
  @container lcc-body (max-width: 360px) {
    .lamp-row { gap: 8px; }
    .meter { flex-basis: 36px; }
    .lamp-value { flex-basis: 38px; }
  }
  @container lcc-body (max-width: 240px) {
    .meter { display: none; }
  }

  :host, ha-card, .body, .chart, .preview, .lamps { min-width: 0; }
  .chart { width: 100%; margin: 4px 0 2px; overflow: hidden; }
  svg { display: block; width: 100%; height: ${CHART_HEIGHT}px; overflow: visible; touch-action: none; }
  svg.editing { touch-action: none; }
  .grid { stroke: var(--divider-color, rgba(0, 0, 0, 0.12)); stroke-width: 1; }
  .axis { fill: var(--secondary-text-color); font-size: 10px; font-family: inherit; }
  .axis-title { fill: var(--secondary-text-color); font-size: 10px; font-weight: 500; opacity: 0.8; }
  .curve {
    fill: none;
    stroke-width: 2.2;
    stroke-linejoin: round;
    stroke-linecap: round;
    transition: opacity 0.15s;
  }
  .curve.focus { stroke-width: 3.2; }
  .curve.dim, .marker.dim, .pt.dim { opacity: 0.22; }
  /* Only the hit areas take the pointer; markers often sit on a point. */
  svg { user-select: none; -webkit-user-select: none; }
  .grid, .axis, .axis-title, .curve, .pt, .cursor, .marker { pointer-events: none; }
  .line-hit { fill: none; stroke: transparent; stroke-width: 18; pointer-events: stroke; cursor: copy; }
  .pt { stroke: var(--ha-card-background, var(--card-background-color, #fff)); stroke-width: 1.5; }
  .pt.drag { stroke-width: 2.5; }
  .hit { fill: transparent; cursor: grab; }
  .hit:active { cursor: grabbing; }
  .cursor { stroke: var(--primary-text-color); stroke-width: 1; stroke-dasharray: 3 3; opacity: 0.45; }
  .marker { fill: var(--ha-card-background, var(--card-background-color, #fff)); stroke-width: 2.5; }

  .preview {
    display: grid;
    grid-template-columns: auto 1fr auto;
    grid-template-areas: "label slider value" "now now now";
    align-items: center;
    column-gap: 12px;
    padding: 8px 12px;
    margin: 6px 0 8px;
    border-radius: 12px;
    background: var(--huis-control-background, var(--secondary-background-color, rgba(0, 0, 0, 0.04)));
  }
  .preview-label { grid-area: label; font-size: 13px; font-weight: 500; color: var(--primary-text-color); }
  .slider { grid-area: slider; width: 100%; margin: 0; accent-color: var(--primary-color); cursor: pointer; }
  .preview-value {
    grid-area: value;
    min-width: 44px;
    text-align: right;
    font-size: 14px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    color: var(--primary-text-color);
  }
  .preview-now { grid-area: now; font-size: 11px; color: var(--secondary-text-color); }

  .lamps { display: flex; flex-direction: column; gap: 2px; }
  .lamp { border-radius: 12px; }
  .lamp.selected { background: color-mix(in srgb, var(--lamp-color) 9%, transparent); }
  .lamp-row {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px 8px;
    min-height: 40px;
    box-sizing: border-box;
    border-radius: 12px;
    cursor: pointer;
    user-select: none;
  }
  .lamp-row:hover { background: var(--secondary-background-color, rgba(0, 0, 0, 0.04)); }
  .lamp.selected .lamp-row:hover { background: transparent; }
  .lamp-row:focus-visible { outline: 2px solid var(--primary-color); outline-offset: -2px; }
  .swatch { flex: 0 0 auto; width: 10px; height: 10px; border-radius: 4px; background: var(--lamp-color); }
  .lamp-text { flex: 1; min-width: 0; }
  .lamp-name {
    font-size: 14px;
    color: var(--primary-text-color);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .lamp-curve {
    font-size: 11px;
    color: var(--secondary-text-color);
    font-variant-numeric: tabular-nums;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tag {
    display: inline-block;
    margin-left: 6px;
    padding: 0 6px;
    border-radius: 6px;
    font-size: 10px;
    line-height: 16px;
    vertical-align: 1px;
    color: var(--secondary-text-color);
    background: var(--secondary-background-color, rgba(0, 0, 0, 0.06));
  }
  .tag.warn { color: var(--warning-color, #ffa600); }
  .meter {
    flex: 0 0 64px;
    height: 6px;
    border-radius: 3px;
    background: var(--divider-color, rgba(0, 0, 0, 0.12));
    overflow: hidden;
  }
  .meter-fill { height: 100%; border-radius: 3px; background: var(--lamp-color); transition: width 0.12s; }
  .lamp-value {
    flex: 0 0 42px;
    text-align: right;
    font-size: 13px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    color: var(--primary-text-color);
  }
  .lamp.is-off .lamp-value { color: var(--secondary-text-color); font-weight: 500; }

  .editor { padding: 2px 8px 10px 28px; }
  .editor-head, .point {
    display: grid;
    grid-template-columns: 84px 20px 84px 28px;
    align-items: center;
    gap: 6px;
  }
  .editor-head { font-size: 11px; color: var(--secondary-text-color); padding: 0 0 4px; }
  .point { padding: 2px 0; }
  .arrow { --mdc-icon-size: 16px; color: var(--secondary-text-color); justify-self: center; }
  .num {
    width: 100%;
    box-sizing: border-box;
    height: 32px;
    padding: 0 8px;
    border: 1px solid var(--divider-color, rgba(0, 0, 0, 0.12));
    border-radius: 8px;
    background: var(--card-background-color, #fff);
    color: var(--primary-text-color);
    font: inherit;
    font-size: 14px;
    font-variant-numeric: tabular-nums;
  }
  .num:focus { outline: none; border-color: var(--primary-color); box-shadow: 0 0 0 1px var(--primary-color); }
  .empty { font-size: 12px; color: var(--secondary-text-color); padding: 4px 0; }
  .editor-error { font-size: 12px; color: var(--error-color, #db4437); min-height: 0; padding: 2px 0; }
  .editor-error:empty { display: none; }

  .btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 34px;
    padding: 0 14px;
    border: none;
    border-radius: 10px;
    font: inherit;
    font-size: 14px;
    font-weight: 500;
    cursor: pointer;
    --mdc-icon-size: 18px;
  }
  .btn:focus-visible { outline: 2px solid var(--primary-color); outline-offset: 1px; }
  .btn:disabled { opacity: 0.45; cursor: default; }
  .btn.primary { background: var(--primary-color); color: var(--text-primary-color, #fff); }
  .btn.ghost { background: transparent; color: var(--primary-color); }
  .btn.ghost:hover:not(:disabled) { background: color-mix(in srgb, var(--primary-color) 10%, transparent); }
  .editor .add { margin-top: 4px; padding: 0 10px 0 6px; height: 30px; font-size: 13px; }

  .hint { font-size: 12px; color: var(--secondary-text-color); padding: 10px 2px 0; line-height: 1.45; }

  .footer {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
    padding-top: 12px;
    margin-top: 10px;
    border-top: 1px solid var(--divider-color, rgba(0, 0, 0, 0.12));
  }
  .dirty { flex: 1; font-size: 12px; color: var(--secondary-text-color); }

  .message-slot:empty { display: none; }
  .message-slot { padding-top: 10px; }
  .notice {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 10px 12px;
    border-radius: 12px;
    font-size: 13px;
    line-height: 1.4;
    color: var(--primary-text-color);
    background: var(--secondary-background-color, rgba(0, 0, 0, 0.04));
    --mdc-icon-size: 18px;
  }
  .notice ha-icon { flex: 0 0 auto; color: var(--secondary-text-color); }
  .notice.muted { color: var(--secondary-text-color); }
  .notice.error { background: color-mix(in srgb, var(--error-color, #db4437) 10%, transparent); }
  .notice.error ha-icon { color: var(--error-color, #db4437); }
  .notice.info { background: color-mix(in srgb, var(--success-color, #43a047) 10%, transparent); }
  .notice.info ha-icon { color: var(--success-color, #43a047); }
`;

customElements.define("lightener-curve-card", LightenerCurveCard);

/* ------------------------------------------------------------------ *
 * Registration
 * ------------------------------------------------------------------ */

window.customCards = window.customCards || [];
window.customCards.push({
  type: "lightener-curve-card",
  name: "Lightener Curve Card",
  description: "Shows and edits the brightness curves of a Lightener light, with a preview slider.",
  preview: false,
  documentationURL: "https://github.com/Gessink/lightener-curve-card",
});

console.info(
  `%c LIGHTENER-CURVE-CARD %c v${VERSION} `,
  "color:#fff;background:#5262e8;font-weight:700",
  "color:#5262e8;background:#fff;font-weight:700"
);
