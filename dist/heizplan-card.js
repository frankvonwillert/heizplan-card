/**
 * heizplan-card: Heizpläne aus Home-Assistant-Schedule-Helpern ansehen und bearbeiten.
 *
 * Aufbau der Datei:
 *   1. Logik    reine Funktionen ohne DOM und ohne HA (in test/ geprüft)
 *   2. Stile
 *   3. Karte    Web Component: Anzeige, Entwurf, Speichern
 *
 * Intern sind Zeiten Minuten seit Mitternacht (0 bis 1440). Ein Plan ist ein Array
 * mit 7 Tagen (Index 0 = Montag), jeder Tag ein sortiertes Array {from, to, data?}.
 */

export const VERSION = "0.3.0";

/* ------------------------------------------------------------------ 1. Logik */

export const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
export const SHORT = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
const LONG = ["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"];
export const DAY_END = 1440;
export const STEP = 15;

/** Welche Tage in welchem Modus gemeinsam bearbeitet werden. */
export const GROUPS = {
  all: [[0, 1, 2, 3, 4, 5, 6]],
  week: [[0, 1, 2, 3, 4], [5], [6]],
  each: [[0], [1], [2], [3], [4], [5], [6]],
};

const clone = (value) => JSON.parse(JSON.stringify(value));
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const snap = (minutes) => Math.round(minutes / STEP) * STEP;

/** "07:30:00" -> 450, "24:00:00" -> 1440. Sekunden bleiben als Bruchteil erhalten. */
export function toMinutes(text) {
  const [h, m, s = 0] = String(text).split(":").map(Number);
  return h * 60 + m + s / 60;
}

export function toTime(minutes) {
  const total = Math.round(minutes * 60);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
}

export function parsePlan(item) {
  return DAYS.map((day) =>
    (item[day] || [])
      .map((b) => {
        const block = { from: toMinutes(b.from), to: toMinutes(b.to) };
        if (b.data && Object.keys(b.data).length) block.data = { ...b.data };
        return block;
      })
      .sort((a, b) => a.from - b.from),
  );
}

/** Vergleichbare Textform eines Tages, unabhängig von der Reihenfolge der data-Schlüssel. */
const dayKey = (blocks) =>
  JSON.stringify(
    blocks.map((b) => [toTime(b.from), toTime(b.to), Object.entries(b.data || {}).sort(([a], [c]) => (a < c ? -1 : 1))]),
  );
export const sameDay = (a, b) => dayKey(a) === dayKey(b);
export const samePlan = (a, b) => a.every((day, i) => sameDay(day, b[i]));

/** Letzte Prüfung vor dem Schreiben, gleiche Regeln wie in HA. Liefert Fehlertext oder null. */
export function validatePlan(plan) {
  if (!Array.isArray(plan) || plan.length !== 7) return "Der Plan hat nicht genau 7 Tage.";
  for (let d = 0; d < 7; d++) {
    let previous = 0;
    for (const b of plan[d]) {
      if (!(b.from >= 0 && b.to <= DAY_END && b.from < b.to)) return `${LONG[d]}: ungültige Zeit.`;
      if (b.from < previous) return `${LONG[d]}: Blöcke überlappen sich.`;
      previous = b.to;
    }
  }
  return null;
}

/**
 * Vollständige Daten für schedule/update. HA ersetzt den Helper komplett, deshalb
 * kommen name, icon usw. aus dem frisch gelesenen Helper und immer alle 7 Tage mit.
 */
export function buildUpdate(item, plan) {
  const error = validatePlan(plan);
  if (error) throw new Error(error);
  const data = { schedule_id: item.id };
  for (const [key, value] of Object.entries(item)) {
    if (key !== "id" && value !== null && value !== undefined) data[key] = value;
  }
  DAYS.forEach((day, i) => {
    data[day] = plan[i].map((b) => ({
      from: toTime(b.from),
      to: toTime(b.to),
      ...(b.data && Object.keys(b.data).length ? { data: { ...b.data } } : {}),
    }));
  });
  return data;
}

export const fitsMode = (plan, mode) => GROUPS[mode].every((g) => g.every((d) => sameDay(plan[d], plan[g[0]])));
export const detectMode = (plan) => ["all", "week", "each"].find((mode) => fitsMode(plan, mode));
export const groupOf = (mode, day) => GROUPS[mode].find((g) => g.includes(day));

export function groupName(group) {
  return group.length === 1 ? LONG[group[0]] : `${SHORT[group[0]]}–${SHORT[group[group.length - 1]]}`;
}

/** Plan an einen gröberen Modus anpassen. Uneinheitliche Gruppen übernehmen den Vorlagentag. */
export function applyMode(plan, mode, template) {
  const result = clone(plan);
  for (const group of GROUPS[mode]) {
    if (group.every((d) => sameDay(plan[d], plan[group[0]]))) continue;
    const source = group.includes(template) ? template : group[0];
    for (const d of group) result[d] = clone(plan[source]);
  }
  return result;
}

/** Unterschiedliche Tage, die als Vorlage infrage kommen: [{day, days}]. */
export function templates(plan, mode) {
  const result = [];
  for (const group of GROUPS[mode]) {
    if (group.every((d) => sameDay(plan[d], plan[group[0]]))) continue;
    for (const d of group) {
      const known = result.find((r) => sameDay(plan[r.day], plan[d]));
      if (known) known.days.push(d);
      else result.push({ day: d, days: [d] });
    }
  }
  return result;
}

/** Kante verschieben: stoppt am Nachbarblock und lässt mindestens 15 Minuten übrig. */
export function setEdge(blocks, index, edge, value) {
  const result = clone(blocks);
  const block = result[index];
  const low = edge === "from" ? (result[index - 1]?.to ?? 0) : block.from + STEP;
  const high = edge === "from" ? block.to - STEP : (result[index + 1]?.from ?? DAY_END);
  if (low <= high) block[edge] = clamp(value, low, high);
  return result;
}

/** Nächster Wert im 15-Minuten-Raster, auch wenn der Ausgangswert nicht im Raster liegt. */
export const stepTime = (value, dir) =>
  dir > 0 ? Math.floor(value / STEP) * STEP + STEP : Math.ceil(value / STEP) * STEP - STEP;

export function stepTemp(value, dir, { min = 5, max = 25, step = 0.5 } = {}) {
  return clamp(Math.round((value + dir * step) / step) * step, min, max);
}

/** Neuer Block (höchstens 2 h) an der Stelle `at` oder in der größten Lücke. null = kein Platz. */
export function insertBlock(blocks, at = null) {
  const gaps = [];
  let start = 0;
  for (const b of [...blocks, { from: DAY_END, to: DAY_END }]) {
    if (b.from - start >= STEP) gaps.push({ from: start, to: b.from });
    start = b.to;
  }
  const gap =
    at === null
      ? gaps.reduce((best, g) => (!best || g.to - g.from > best.to - best.from ? g : best), null)
      : gaps.find((g) => at >= g.from && at < g.to);
  if (!gap) return null;
  const length = Math.min(120, gap.to - gap.from);
  const from = clamp(snap((at ?? (gap.from + gap.to) / 2) - length / 2), gap.from, gap.to - length);
  const block = { from, to: from + length };
  const result = [...clone(blocks), block].sort((a, b) => a.from - b.from);
  return { blocks: result, index: result.indexOf(block) };
}

/** In zwei angrenzende Blöcke teilen, beide behalten die Zusatzdaten. null = zu kurz. */
export function splitBlock(blocks, index) {
  const block = blocks[index];
  const middle = snap((block.from + block.to) / 2);
  if (middle - block.from < STEP || block.to - middle < STEP) return null;
  const result = clone(blocks);
  result.splice(index, 1, { ...clone(block), to: middle }, { ...clone(block), from: middle });
  return result;
}

/** Sonderwert setzen oder mit null entfernen. Andere Zusatzdaten bleiben erhalten. */
export function setBlockTemp(blocks, index, value) {
  const result = clone(blocks);
  const data = { ...result[index].data };
  if (value === null) delete data.temperatur;
  else data.temperatur = value;
  if (Object.keys(data).length) result[index].data = data;
  else delete result[index].data;
  return result;
}

export const blockTemp = (block) => {
  const value = block.data?.temperatur;
  return value === undefined || value === null ? null : Number(value);
};

/** Nächster Zeitpunkt, an dem sich die Solltemperatur wirklich ändert: {day, minute, offset, temp}. */
export function nextChange(plan, day, minute, komfort, grund) {
  const tempAt = (d, m) => {
    const block = plan[d].find((b) => m >= b.from && m < b.to);
    return block ? (blockTemp(block) ?? komfort) : grund;
  };
  const current = tempAt(day, minute);
  for (let offset = 0; offset <= 7; offset++) {
    const d = (day + offset) % 7;
    const edges = [0, ...plan[d].flatMap((b) => [b.from, b.to])].filter((m) => m < DAY_END).sort((a, b) => a - b);
    for (const m of edges) {
      if (offset === 0 && m <= minute) continue;
      if (!Object.is(tempAt(d, m), current)) return { day: d, minute: m, offset, temp: tempAt(d, m) };
    }
  }
  return null;
}

/** Ausschnitt des Tages für den Block-Editor, damit Ziehen genau genug ist. */
export function zoomWindow(block) {
  const span = Math.min(DAY_END, Math.max(600, Math.ceil((block.to - block.from + 240) / 120) * 120));
  const start = clamp(Math.floor(((block.from + block.to) / 2 - span / 2) / 60) * 60, 0, DAY_END - span);
  return { start, span };
}

/** Wochentag und Minute in der Zeitzone von Home Assistant, nicht der des Geräts. */
export function localTime(date, timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  return {
    day: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(parts.weekday),
    minute: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

const clock = (minutes) => toTime(minutes).slice(0, 5);
const temp = (value, digits = 0) =>
  Number.isFinite(value) ? `${value.toLocaleString("de-DE", { minimumFractionDigits: digits, maximumFractionDigits: 1 })}°` : "–";
const esc = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const number = (value) => (value === null || value === undefined || value === "" ? NaN : Number(value));

/* ------------------------------------------------------------------ 2. Stile */

const STYLE = `
:host{display:block;scroll-margin-top:72px;
  --hp-komfort:var(--heizplan-komfort,#f59a4a);--hp-sonder:var(--heizplan-sonder,#ffd36e);
  --hp-eco:var(--heizplan-eco,#d3e2ec);--hp-on-warm:#2b1600;--hp-note:#fff1d6;
  --hp-line:var(--divider-color,#dde2e5);--hp-text:var(--primary-text-color,#1b1f22);
  --hp-sub:var(--secondary-text-color,#5d676e);--hp-accent:var(--primary-color,#0277a8);
  --hp-card:var(--ha-card-background,var(--card-background-color,#fff))}
:host([dark]){--hp-komfort:var(--heizplan-komfort,#e98c3c);--hp-sonder:var(--heizplan-sonder,#f0c25a);
  --hp-eco:var(--heizplan-eco,#2b3f4c);--hp-note:#3d3019}
*{box-sizing:border-box}
ha-card{display:block;padding:16px;color:var(--hp-text);font-size:15px;line-height:1.4;container-type:inline-size}
button{font:inherit;color:inherit;background:none;border:1px solid var(--hp-line);border-radius:10px;min-height:44px;padding:0 14px;cursor:pointer;touch-action:manipulation}
button:disabled{opacity:.45;cursor:default}
button:focus-visible{outline:2px solid var(--hp-accent);outline-offset:2px}
button.pri{background:var(--hp-accent);color:var(--text-primary-color,#fff);border-color:transparent;font-weight:600}
button.txt{border:0;color:var(--hp-accent);padding:0}
h2,h3{margin:0;font-weight:600;outline:none}
h2{font-size:18px}
h3{font-size:13px;margin:18px 0 8px;color:var(--hp-sub)}
p{margin:0}
.row{display:flex;align-items:center;justify-content:space-between;gap:10px}
.sub{color:var(--hp-sub);font-size:13px}
.switch{width:52px;min-height:44px;padding:0;border:0;display:grid;place-items:center;flex:none}
.switch span{display:block;width:48px;height:28px;border-radius:14px;background:var(--hp-sub);padding:3px;transition:background .15s}
.switch span::after{content:"";display:block;width:22px;height:22px;border-radius:50%;background:#fff;transition:transform .15s}
.switch[aria-checked=true] span{background:var(--hp-accent)}
.switch[aria-checked=true] span::after{transform:translateX(20px)}
.bar.paused{opacity:.35}
.rooms{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,270px),1fr));gap:10px}
.room{display:block;width:100%;text-align:left;padding:12px}
.room strong{font-weight:600}
.ist{font-size:22px;font-weight:500;font-variant-numeric:tabular-nums}
.bar{position:relative;background:var(--hp-eco);border-radius:6px;height:12px}
.mini{margin:8px 0 4px;overflow:hidden}
.block{position:absolute;top:0;bottom:0;min-height:0;padding:0;border:0;border-radius:0;background:var(--hp-komfort);color:var(--hp-on-warm);
  box-shadow:inset -1px 0 var(--hp-card);font-size:12px;font-weight:600;display:grid;place-items:center;container-type:inline-size}
.block.special{background:var(--hp-sonder)}
.block.first{border-radius:6px 0 0 6px}.block.last{border-radius:0 6px 6px 0;box-shadow:none}.block.first.last{border-radius:6px}
button.block::before{content:"";position:absolute;inset:0 -6px}
button.block:focus-visible{z-index:2}
.block span{white-space:nowrap}
@container (max-width:21px){.block span{display:none}}
@container (max-width:33px){.block span.wide{display:none}}
.now{position:absolute;top:0;bottom:0;width:2px;background:var(--hp-text);pointer-events:none}
.day{display:flex;align-items:center;gap:8px;margin-bottom:6px}
.day>span{width:24px;font-size:13px;flex:none}
.day .bar{height:36px;flex:1}
.today{font-weight:700}
.axis{display:flex;justify-content:space-between;font-size:11px;color:var(--hp-sub)}
.week .axis{margin-left:32px}
.seg{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;border:1px solid var(--hp-line);border-radius:10px;overflow:hidden;margin:14px 0}
.seg button{border:0;border-radius:0;padding:4px;font-size:13px}
.seg button:focus-visible{outline-offset:-3px}
[aria-pressed=true]{background:var(--hp-accent);color:var(--text-primary-color,#fff);font-weight:600}
.step{display:flex;align-items:center;gap:6px}
.step button{width:44px;padding:0;font-size:20px}
.step output{min-width:62px;text-align:center;font-weight:600;font-variant-numeric:tabular-nums}
.line{padding:6px 0}
.dot{display:inline-block;width:12px;height:12px;border-radius:3px;margin-right:6px;vertical-align:-1px}
.acts{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}
.acts button{flex:1 1 auto}
.chips button{flex:0 1 auto}
.save{position:sticky;bottom:0;z-index:3;margin:16px -16px -16px;padding:12px 16px;border-top:1px solid var(--hp-line);background:var(--hp-card);
  border-radius:0 0 var(--ha-card-border-radius,12px) var(--ha-card-border-radius,12px)}
.note{background:var(--hp-note);border-radius:10px;padding:12px;margin-top:12px}
.note .acts button{border-color:currentColor}
.save .note{margin:0 0 12px}
.zoom{position:relative;height:52px;margin:16px 0 4px;touch-action:none}
.handle{position:absolute;top:-4px;bottom:-4px;width:44px;cursor:ew-resize;touch-action:none;z-index:2}
.handle::after{content:"";position:absolute;top:18px;bottom:18px;width:4px;border-radius:2px;background:var(--hp-on-warm)}
.handle.from{margin-left:-32px}.handle.from::after{right:5px}
.handle.to{margin-left:-12px}.handle.to::after{left:5px}
.pick{display:block;width:100%;text-align:left;padding:10px 12px;margin-top:8px}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}
`;

/* ------------------------------------------------------------------ 3. Karte */

/** Die einzigen Schreibzugriffe der Karte. Insbesondere nie climate.* oder tado.*. */
const ALLOWED_WRITES = ["schedule/update", "input_number.set_value", "input_boolean.toggle", "input_button.press"];

/** Entwürfe überleben so einen Wechsel des Dashboard-Tabs (nicht das Neuladen der Seite). */
const DRAFTS = new Map();

const errorText = (error) => {
  if (error?.code === "unauthorized") return "Dafür sind Administratorrechte nötig.";
  return error?.message || (typeof error === "string" ? error : "Keine Verbindung zu Home Assistant.");
};

export class HeizplanCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._items = null; // schedule-Helper nach id, null = noch nicht geladen
    this._screen = { name: "rooms" };
    this._message = null; // {kind: "info" | "error" | "conflict", text}
    this._busy = false;
    const root = this.shadowRoot;
    root.addEventListener("click", (e) => this._onClick(e));
    root.addEventListener("pointerdown", (e) => this._onPointerDown(e));
    root.addEventListener("pointermove", (e) => this._onPointerMove(e));
    this._release = () => this._onPointerUp();
  }

  static getStubConfig() {
    return { rooms: [{ id: "wohnzimmer", name: "Wohnzimmer" }] };
  }

  setConfig(config) {
    if (!Array.isArray(config.rooms) || !config.rooms.length) {
      throw new Error("heizplan-card: „rooms“ muss mindestens einen Raum enthalten.");
    }
    this._title = config.title ?? "Heizplan";
    this._away = config.away_entity || "input_boolean.heizung_abwesend";
    this._resumeAll = config.resume_all_entity || "input_button.heizung_alle_plan_fortsetzen";
    const seen = new Set();
    this._rooms = config.rooms.map((r) => {
      if (!r || !/^[a-z0-9_]+$/.test(r.id || "")) {
        throw new Error("heizplan-card: Jeder Raum braucht eine „id“ aus a–z, 0–9 und _.");
      }
      if (seen.has(r.id)) throw new Error(`heizplan-card: Raum „${r.id}“ ist doppelt.`);
      seen.add(r.id);
      const schedule = r.schedule || `schedule.heizplan_${r.id}`;
      return {
        id: r.id,
        name: r.name || r.id,
        floor: r.floor || "",
        schedule,
        scheduleId: r.schedule_id || schedule.split(".")[1],
        komfort: r.comfort || `input_number.heizung_${r.id}_komforttemperatur`,
        grund: r.eco || `input_number.heizung_${r.id}_grundtemperatur`,
        climate: r.climate || `climate.${r.id}`,
        valve: r.valve || `sensor.${r.id}_heizung`,
        overlay: r.overlay || `binary_sensor.${r.id}_overlay`,
        dauerEco: r.eco_switch || `input_boolean.heizung_${r.id}_dauer_eco`,
        resume: r.resume_button || `input_button.heizung_${r.id}_plan_fortsetzen`,
      };
    });
    this._watched = [this._away, this._resumeAll, ...this._rooms.flatMap((r) => [r.schedule, r.komfort, r.grund, r.climate, r.valve, r.overlay, r.dauerEco, r.resume])];
    this._screen = { name: "rooms" };
    this._render();
  }

  getCardSize() {
    return 12;
  }

  getGridOptions() {
    return { columns: "full", min_columns: 6 };
  }

  set hass(hass) {
    const old = this._hass;
    this._hass = hass;
    this.toggleAttribute("dark", !!hass.themes?.darkMode);
    if (!old) this._subscribe();
    const changed =
      !old || old.user?.is_admin !== hass.user?.is_admin || this._watched?.some((id) => old.states[id] !== hass.states[id]);
    if (changed) this._render();
  }

  connectedCallback() {
    window.addEventListener("pointerup", this._release);
    window.addEventListener("pointercancel", this._release);
    this._timer = setInterval(() => this._render(), 60000);
    this._subscribe();
    this._render();
  }

  disconnectedCallback() {
    window.removeEventListener("pointerup", this._release);
    window.removeEventListener("pointercancel", this._release);
    clearInterval(this._timer);
    this._pressed = false;
    this._drag = null;
    this._subscription?.then((unsubscribe) => unsubscribe?.()).catch(() => {});
    this._subscription = null;
  }

  /* ---------- Lesen ---------- */

  /** HA schickt zuerst alle Helper und danach jede Änderung. Geht auch ohne Admin-Rechte. */
  _subscribe() {
    if (this._subscription || !this._hass || !this.isConnected) return;
    this._subscription = this._hass.connection.subscribeMessage(
      (changes) => {
        const items = { ...this._items };
        for (const c of changes) {
          if (c.change_type === "removed") delete items[c.schedule_id];
          else items[c.schedule_id] = c.item;
        }
        this._items = items;
        this._refreshDrafts();
        this._render();
      },
      { type: "schedule/subscribe" },
    );
    this._subscription.catch((error) => {
      this._subscription = null;
      this._message = { kind: "error", text: `Zeitpläne konnten nicht geladen werden. ${errorText(error)}` };
      this._render();
    });
  }

  /** Unveränderte Entwürfe folgen dem Live-Stand. Veränderte bleiben, der Konflikt fällt beim Speichern auf. */
  _refreshDrafts() {
    for (const [id, draft] of DRAFTS) {
      if (!this._items[id] || this._busy || !samePlan(draft.plan, draft.base)) continue;
      draft.base = parsePlan(this._items[id]);
      draft.plan = clone(draft.base);
      if (!fitsMode(draft.plan, draft.mode)) draft.mode = detectMode(draft.plan);
    }
  }

  get _admin() {
    return !!this._hass?.user?.is_admin;
  }

  _state(id) {
    return this._hass.states[id];
  }

  _value(id) {
    return number(this._state(id)?.state);
  }

  _limits(id) {
    const a = this._state(id)?.attributes || {};
    return { min: a.min ?? 5, max: a.max ?? 25, step: a.step ?? 0.5 };
  }

  _now() {
    return localTime(new Date(), this._hass.config?.time_zone);
  }

  _draft(room) {
    let draft = DRAFTS.get(room.scheduleId);
    const item = this._items?.[room.scheduleId];
    if (!draft && item) {
      const base = parsePlan(item);
      draft = { base, plan: clone(base), mode: detectMode(base), komfort: null, grund: null };
      DRAFTS.set(room.scheduleId, draft);
    }
    return draft;
  }

  /** Temperatur im Entwurf, sonst der aktuelle Wert aus HA. */
  _temp(room, which) {
    return DRAFTS.get(room.scheduleId)?.[which] ?? this._value(room[which]);
  }

  _dirty(room) {
    const draft = DRAFTS.get(room.scheduleId);
    if (!draft) return false;
    return (
      !samePlan(draft.plan, draft.base) ||
      ["komfort", "grund"].some((which) => draft[which] !== null && draft[which] !== this._value(room[which]))
    );
  }

  /** Gleiche Regel wie in der Automation: Overlay an und nicht vom Typ TIMER = manuell. */
  _isManual(room) {
    const overlay = this._state(room.overlay);
    return overlay?.state === "on" && overlay.attributes.termination !== "TIMER";
  }

  /** Dauer-Eco: die Automation hält den Raum auf Eco, solange der Schalter an ist. Der Plan bleibt erhalten. */
  _isDauerEco(room) {
    return this._state(room.dauerEco)?.state === "on";
  }

  _status(room) {
    const climate = this._state(room.climate);
    const plan = this._state(room.schedule);
    const offline = !climate || climate.state === "unavailable";
    const away = this._state(this._away)?.state === "on";
    let mode = plan?.state === "on" ? "🔥 Komfort" : "🌙 Eco";
    if (this._isDauerEco(room)) mode = "🌙 Dauer-Eco";
    if (away) mode = "✈️ abwesend";
    if (this._isManual(room)) mode = "✋ manuell";
    if (offline) mode = "nicht erreichbar";
    return {
      mode,
      ist: number(climate?.attributes.current_temperature),
      soll: number(climate?.attributes.temperature),
      next: this._nextText(room, away),
    };
  }

  /** Die Automation überschreibt manuelle Werte beim nächsten Ereignis des Zeitplans. */
  _manualUntil(room) {
    const event = this._state(room.schedule)?.attributes.next_event;
    if (!event) return "bis auf Weiteres";
    const now = this._now();
    const at = localTime(new Date(event), this._hass.config?.time_zone);
    return `bis ${at.day === now.day ? "" : `${SHORT[at.day]} `}${clock(at.minute)}`;
  }

  /** „Zurück zum Plan“ geht nur, wenn der Knopf-Helper in HA existiert (die Automation reagiert darauf). */
  _canResume(entity) {
    return this._admin && !!this._state(entity) && this._state(entity).state !== "unavailable";
  }

  _nextText(room, away) {
    const item = this._items?.[room.scheduleId];
    if (!item) return this._items ? "Zeitplan nicht gefunden" : "Zeitplan wird geladen …";
    const now = this._now();
    if (this._isManual(room)) return `manuell ${this._manualUntil(room)}`;
    if (away) return "Eco, bis „Abwesend“ aus ist";
    if (this._isDauerEco(room)) return "Eco, bis „Dauer-Eco“ aus ist";
    const next = nextChange(parsePlan(item), now.day, now.minute, this._value(room.komfort), this._value(room.grund));
    if (!next) return "kein Wechsel";
    return `${next.offset ? `${SHORT[next.day]} ` : ""}${clock(next.minute)} → ${temp(next.temp)}`;
  }

  /* ---------- Schreiben ---------- */

  async _write(action, data) {
    if (!ALLOWED_WRITES.includes(action)) throw new Error(`Nicht erlaubt: ${action}`);
    if (!this._admin) throw { code: "unauthorized" };
    if (action === "schedule/update") return this._hass.callWS({ type: action, ...data });
    const [domain, service] = action.split(".");
    return this._hass.callService(domain, service, data);
  }

  async _readItem(id) {
    const item = (await this._hass.callWS({ type: "schedule/list" })).find((i) => i.id === id);
    if (!item) throw new Error("Der Zeitplan wurde in Home Assistant nicht gefunden.");
    return item;
  }

  /**
   * Speichern: frisch lesen, auf fremde Änderungen prüfen, komplett schreiben, zurücklesen,
   * danach die Temperaturen. Bei einem Fehler bleibt im Entwurf, was noch nicht geschrieben ist.
   */
  async _save(room) {
    const draft = DRAFTS.get(room.scheduleId);
    if (this._busy || !draft || !this._dirty(room)) return;
    this._busy = true;
    this._message = null;
    this._render();
    const done = [];
    try {
      if (!samePlan(draft.plan, draft.base)) {
        const fresh = await this._readItem(room.scheduleId);
        const live = parsePlan(fresh);
        if (!samePlan(live, draft.base) && !samePlan(live, draft.plan)) {
          draft.conflict = live;
          this._message = { kind: "conflict" };
          return;
        }
        if (!samePlan(live, draft.plan)) {
          await this._write("schedule/update", buildUpdate(fresh, draft.plan));
          const check = await this._readItem(room.scheduleId);
          this._items = { ...this._items, [room.scheduleId]: check };
          if (!samePlan(parsePlan(check), draft.plan)) {
            throw new Error("Home Assistant hat den Zeitplan anders gespeichert als gesendet.");
          }
        }
        draft.base = clone(draft.plan);
        done.push("Zeitplan");
      }
      for (const [which, label] of [["komfort", "Komforttemperatur"], ["grund", "Eco-Temperatur"]]) {
        const value = draft[which];
        if (value === null) continue;
        if (value !== this._value(room[which])) {
          await this._write("input_number.set_value", { entity_id: room[which], value });
          done.push(label);
        }
        draft[which] = null;
      }
      this._message = { kind: "info", text: "Gespeichert." };
    } catch (error) {
      const saved = done.length ? `Schon gespeichert: ${done.join(", ")}. ` : "";
      this._message = { kind: "error", text: `Speichern fehlgeschlagen. ${saved}${errorText(error)}` };
    } finally {
      this._busy = false;
      this._refreshDrafts();
      this._render();
    }
  }

  /** Knopf drücken: die Automation setzt den Raum sofort auf den Planwert. Die Karte stellt nichts selbst. */
  async _resume(entity, label) {
    try {
      this._message = null;
      await this._write("input_button.press", { entity_id: entity });
      this._message = { kind: "info", text: `${label}: Plan wird übernommen. Tado meldet den neuen Wert nach wenigen Sekunden.` };
    } catch (error) {
      this._message = { kind: "error", text: `„Zurück zum Plan“ hat nicht geklappt. ${errorText(error)}` };
    }
    this._render();
  }

  /** Schalter wirken sofort, ohne „Speichern“: genau wie der Schalter in HA selbst. */
  async _toggle(entity, label) {
    try {
      this._message = null;
      await this._write("input_boolean.toggle", { entity_id: entity });
    } catch (error) {
      this._message = { kind: "error", text: `„${label}“ wurde nicht geändert. ${errorText(error)}` };
      this._render();
    }
  }

  /* ---------- Bedienung ---------- */

  get _room() {
    return this._rooms.find((r) => r.id === this._screen.room);
  }

  _go(screen) {
    const from = this._screen;
    this._screen = screen;
    this._render();
    const root = this.shadowRoot;
    const target =
      screen.name === "rooms" && from.room ? root.querySelector(`[data-act=room][data-room="${from.room}"]`) : root.querySelector("h2");
    target?.focus({ preventScroll: true });
    if (screen.name === "rooms") target?.scrollIntoView({ block: "nearest" });
    else if (this.getBoundingClientRect().top < 0) this.scrollIntoView({ block: "start" });
  }

  /** Änderung auf alle Tage der Gruppe anwenden, zu der `day` im aktuellen Modus gehört. */
  _edit(day, change) {
    const draft = this._draft(this._room);
    const blocks = change(draft.plan[day]);
    for (const d of groupOf(draft.mode, day)) draft.plan[d] = clone(blocks);
    this._message = null;
  }

  _openBlock(day, index) {
    const block = this._draft(this._room).plan[day][index];
    this._go({ name: "block", room: this._room.id, day, index, window: zoomWindow(block) });
  }

  _insert(day, at) {
    const added = insertBlock(this._draft(this._room).plan[day], at);
    if (!added) {
      this._message = { kind: "error", text: "An diesem Tag ist kein Platz für einen weiteren Block." };
      this._go({ name: "room", room: this._room.id });
      return;
    }
    this._edit(day, () => added.blocks);
    this._openBlock(day, added.index);
  }

  /** Ausschnitt nachziehen, sobald eine Blockkante an seinen Rand kommt. */
  _adjustWindow() {
    const s = this._screen;
    const block = this._draft(this._room).plan[s.day][s.index];
    const end = s.window.start + s.window.span;
    const tightLeft = s.window.start > 0 && block.from - s.window.start < 60;
    const tightRight = end < DAY_END && end - block.to < 60;
    if (tightLeft || tightRight) s.window = zoomWindow(block);
  }

  _onClick(event) {
    const el = event.target.closest?.("[data-act]");
    this._pressed = false;
    if (!el || el.disabled || this._busy) return;
    const { act } = el.dataset;
    const s = this._screen;
    const room = this._room;
    if (act === "room") {
      this._message = null;
      return this._go({ name: "room", room: el.dataset.room });
    }
    if (act === "rooms") {
      this._message = null;
      return this._go({ name: "rooms" });
    }
    if (act === "back") return this._go({ name: "room", room: room.id });
    if (!this._admin) return; // ab hier wird nur noch bearbeitet
    if (act === "away") return this._toggle(this._away, "Abwesend");
    if (act === "dauer-eco") return this._toggle(room.dauerEco, "Dauer-Eco");
    if (act === "resume") return this._resume(room.resume, room.name);
    if (act === "resume-all") return this._resume(this._resumeAll, "Alle Räume");

    const draft = this._draft(room);
    const day = Number(el.dataset.day);
    const dir = Number(el.dataset.dir);
    switch (act) {
      case "mode": {
        const mode = el.dataset.mode;
        if (!fitsMode(draft.plan, mode)) return this._go({ name: "template", room: room.id, mode });
        draft.mode = mode;
        break;
      }
      case "template":
        draft.plan = applyMode(draft.plan, s.mode, day);
        draft.mode = s.mode;
        this._message = null;
        return this._go({ name: "room", room: room.id });
      case "block":
        return this._openBlock(day, Number(el.dataset.index));
      case "add-at": {
        const rect = el.getBoundingClientRect();
        return this._insert(day, clamp(((event.clientX - rect.left) / rect.width) * DAY_END, 0, DAY_END - 1));
      }
      case "add":
        if (draft.mode === "all") return this._insert(0, null);
        return this._go({ name: "add", room: room.id });
      case "add-day":
        return this._insert(day, null);
      case "edge":
        this._edit(s.day, (b) => setEdge(b, s.index, el.dataset.edge, stepTime(b[s.index][el.dataset.edge], dir)));
        this._adjustWindow();
        break;
      case "own":
        this._edit(s.day, (b) =>
          setBlockTemp(b, s.index, el.dataset.own === "1" ? (blockTemp(b[s.index]) ?? this._temp(room, "komfort")) : null),
        );
        break;
      case "block-temp":
        this._edit(s.day, (b) => setBlockTemp(b, s.index, stepTemp(blockTemp(b[s.index]), dir, this._limits(room.komfort))));
        break;
      case "split": {
        const blocks = splitBlock(draft.plan[s.day], s.index);
        if (blocks) this._edit(s.day, () => blocks);
        return this._go({ name: "room", room: room.id });
      }
      case "delete":
        this._edit(s.day, (b) => b.filter((_, i) => i !== s.index));
        return this._go({ name: "room", room: room.id });
      case "temp": {
        const { which } = el.dataset;
        const value = stepTemp(this._temp(room, which), dir, this._limits(room[which]));
        draft[which] = value === this._value(room[which]) ? null : value;
        this._message = null;
        break;
      }
      case "copy-day":
        return this._go({ name: "copy-day", room: room.id, source: groupOf(draft.mode, this._now().day)[0], targets: [] });
      case "copy-source":
        s.source = day;
        s.targets = s.targets.filter((t) => t !== day);
        break;
      case "copy-target":
        s.targets = s.targets.includes(day) ? s.targets.filter((t) => t !== day) : [...s.targets, day];
        break;
      case "copy-day-go": {
        const blocks = draft.plan[s.source];
        for (const target of s.targets) this._edit(target, () => clone(blocks));
        return this._go({ name: "room", room: room.id });
      }
      case "copy-room":
        return this._go({ name: "copy-room", room: room.id });
      case "copy-room-go": {
        const target = this._rooms.find((r) => r.id === el.dataset.room);
        const targetDraft = this._draft(target);
        targetDraft.plan = clone(draft.plan);
        targetDraft.mode = draft.mode;
        this._message = { kind: "info", text: `Plan von „${room.name}“ übernommen. Er gilt erst nach dem Speichern.` };
        return this._go({ name: "room", room: target.id });
      }
      case "save":
        return this._save(room);
      case "discard":
      case "reload":
        DRAFTS.delete(room.scheduleId);
        this._message = null;
        break;
      case "overwrite":
        // Nur genau den Stand überschreiben, vor dem gewarnt wurde; _save prüft erneut.
        draft.base = draft.conflict;
        delete draft.conflict;
        return this._save(room);
      default:
        return;
    }
    this._render();
  }

  /* Ziehen der Kanten im Block-Editor */

  _onPointerDown(event) {
    clearTimeout(this._releaseTimer);
    this._pressed = true;
    const handle = event.target.closest?.(".handle");
    if (!handle || this._busy || event.button > 0) return;
    event.preventDefault();
    const s = this._screen;
    const rect = this.shadowRoot.querySelector(".zoom").getBoundingClientRect();
    const { edge } = handle.dataset;
    const perPixel = s.window.span / rect.width;
    const value = this._draft(this._room).plan[s.day][s.index][edge];
    handle.setPointerCapture(event.pointerId);
    this._drag = { id: event.pointerId, edge, perPixel, startX: event.clientX, value };
  }

  _onPointerMove(event) {
    const drag = this._drag;
    if (!drag || drag.id !== event.pointerId) return;
    const s = this._screen;
    const raw = drag.value + (event.clientX - drag.startX) * drag.perPixel;
    const value = clamp(snap(raw), s.window.start, s.window.start + s.window.span);
    if (Math.abs(event.clientX - drag.startX) < 3 && !drag.moved) return;
    drag.moved = true;
    this._edit(s.day, (b) => setEdge(b, s.index, drag.edge, value));
    // Während des Ziehens nur Werte anpassen: Neuzeichnen würde den Griff entfernen.
    const block = this._draft(this._room).plan[s.day][s.index];
    const root = this.shadowRoot;
    const pos = (m) => `${((m - s.window.start) / s.window.span) * 100}%`;
    const selected = root.querySelector(".zoom .selected");
    selected.style.left = pos(block.from);
    selected.style.width = `${((block.to - block.from) / s.window.span) * 100}%`;
    for (const edge of ["from", "to"]) {
      root.querySelector(`.handle.${edge}`).style.left = pos(block[edge]);
      root.querySelector(`output[data-edge=${edge}]`).textContent = clock(block[edge]);
    }
    root.querySelector("h2").textContent = `${clock(block.from)} – ${clock(block.to)}`;
  }

  _onPointerUp() {
    if (this._drag) {
      this._drag = null;
      this._pressed = false;
      this._adjustWindow();
      this._render();
      return;
    }
    // Der click folgt erst nach pointerup. So lange warten, sonst verschwindet der Knopf vorher.
    clearTimeout(this._releaseTimer);
    this._releaseTimer = setTimeout(() => {
      this._pressed = false;
      if (this._pending) this._render();
    }, 100);
  }

  /* ---------- Anzeige ---------- */

  _render() {
    if (!this._hass || !this._rooms || !this.isConnected) return;
    // Bei gedrücktem Finger nicht neu zeichnen, sondern danach (siehe _onPointerUp).
    if (this._pressed) {
      this._pending = true;
      return;
    }
    this._pending = false;
    const root = this.shadowRoot;
    const active = root.activeElement;
    const key = active ? JSON.stringify(active.dataset) : null;
    const s = this._screen;
    if (s.name !== "rooms" && !this._items?.[this._room?.scheduleId]) this._screen = { name: "rooms" };
    else if (s.name === "block" && !this._draft(this._room).plan[s.day][s.index]) this._screen = { name: "room", room: s.room };
    const body = {
      rooms: () => this._rRooms(),
      room: () => this._rRoom(),
      block: () => this._rBlock(),
      template: () => this._rTemplate(),
      add: () => this._rAdd(),
      "copy-day": () => this._rCopyDay(),
      "copy-room": () => this._rCopyRoom(),
    }[this._screen.name]();
    root.innerHTML = `<style>${STYLE}</style><ha-card>${body}</ha-card>`;
    if (key && key !== "{}") {
      [...root.querySelectorAll("button")].find((b) => JSON.stringify(b.dataset) === key)?.focus({ preventScroll: true });
    }
  }


  _bar(blocks, { cls = "", komfort, now = null, day = null, editable = false, labels = true } = {}) {
    const html = blocks
      .map((b, i) => {
        const own = blockTemp(b);
        const value = own ?? komfort;
        const style = `left:${(b.from / DAY_END) * 100}%;width:${((b.to - b.from) / DAY_END) * 100}%`;
        const label = labels ? `<span class="${Number.isInteger(value) ? "" : "wide"}">${temp(value)}</span>` : "";
        const css = `block${own === null ? "" : " special"}${b.from === 0 ? " first" : ""}${b.to === DAY_END ? " last" : ""}`;
        return editable
          ? `<button class="${css}" style="${style}" data-act="block" data-day="${day}" data-index="${i}" aria-label="${LONG[day]} ${clock(b.from)} bis ${clock(b.to)}, ${temp(value)}, bearbeiten">${label}</button>`
          : `<div class="${css}" style="${style}">${label}</div>`;
      })
      .join("");
    const marker = now === null ? "" : `<div class="now" style="left:${(now / DAY_END) * 100}%"></div>`;
    return `<div class="bar ${cls}" ${editable ? `data-act="add-at" data-day="${day}"` : ""}>${html}${marker}</div>`;
  }

  _rMessage() {
    const m = this._message;
    if (!m) return "";
    if (m.kind === "conflict") {
      return `<div class="note" role="alert"><p><strong>Der Plan wurde inzwischen woanders geändert</strong></p>
        Es wurde nichts gespeichert.<div class="acts"><button data-act="reload">Neu laden</button>
        <button data-act="overwrite">Meine Version speichern</button></div></div>`;
    }
    return `<div class="note" role="${m.kind === "error" ? "alert" : "status"}">${esc(m.text)}</div>`;
  }

  _rReadOnly() {
    return this._admin ? "" : `<div class="note"><strong>Nur Anzeige.</strong> Den Heizplan kann nur ein Administrator ändern.</div>`;
  }

  _rResumeAll() {
    const count = this._rooms.filter((r) => this._isManual(r)).length;
    if (!count || !this._canResume(this._resumeAll)) return "";
    return `<div class="acts"><button class="pri" data-act="resume-all">Alle zurück zum Plan (${count})</button></div>`;
  }

  _rRooms() {
    const away = this._state(this._away);
    const now = this._now();
    const floors = [...new Set(this._rooms.map((r) => r.floor))];
    const tile = (room) => {
      const st = this._status(room);
      const item = this._items?.[room.scheduleId];
      const bar = item ? this._bar(parsePlan(item)[now.day], { cls: `mini${this._isDauerEco(room) ? " paused" : ""}`, now: now.minute, labels: false }) : `<div class="bar mini"></div>`;
      return `<button class="room" data-act="room" data-room="${room.id}" ${item ? "" : "disabled"}>
        <div class="row"><div><strong>${esc(room.name)}</strong><div class="sub">${st.mode} · Soll ${temp(st.soll)}</div></div>
        <span class="ist">${temp(st.ist, 1)}</span></div>${bar}
        <div class="row sub"><span>${st.next}</span>${this._dirty(room) ? "<strong>ungespeichert</strong>" : ""}</div></button>`;
    };
    return `<div class="row"><div><h2 tabindex="-1">${esc(this._title)}</h2><div class="sub">Abwesend: überall Eco</div></div>
      <button class="switch" role="switch" data-act="away" aria-label="Abwesend" aria-checked="${away?.state === "on"}" ${
        this._admin && away && away.state !== "unavailable" ? "" : "disabled"
      }><span></span></button></div>${this._rReadOnly()}${this._rResumeAll()}${this._rMessage()}
      ${floors
        .map(
          (f) =>
            `${f ? `<h3>${esc(f)}</h3>` : `<div style="height:14px"></div>`}<div class="rooms">${this._rooms
              .filter((r) => r.floor === f)
              .map(tile)
              .join("")}</div>`,
        )
        .join("")}`;
  }

  _rStepper(label, value, attrs, disabled = false, output = "") {
    const button = (dir, sign, word) =>
      `<button ${attrs} data-dir="${dir}" aria-label="${label} ${word}" ${disabled ? "disabled" : ""}>${sign}</button>`;
    const words = attrs.includes('"edge"') ? ["früher", "später"] : ["kälter", "wärmer"];
    return `<div class="step">${button(-1, "−", words[0])}<output ${output}>${value}</output>${button(1, "+", words[1])}</div>`;
  }

  _rManual(room, st) {
    if (!this._isManual(room)) return "";
    const button = this._canResume(room.resume) ? `<div class="acts"><button class="pri" data-act="resume">Zurück zum Plan</button></div>` : "";
    return `<div class="note"><strong>✋ Manuell verstellt</strong> auf ${temp(st.soll)}, ${this._manualUntil(room)}.${button}</div>`;
  }

  /** Nur wenn der Schalter in HA existiert; sonst gibt es Dauer-Eco für diesen Raum nicht. */
  _rDauerEco(room) {
    const sw = this._state(room.dauerEco);
    if (!sw) return "";
    const on = sw.state === "on";
    return `<div class="row line"><div><strong>Dauer-Eco</strong><div class="sub">${
      on ? "Der Plan ruht, der Raum bleibt auf Eco." : "Raum dauerhaft auf Eco, der Plan bleibt erhalten."
    }</div></div><button class="switch" role="switch" data-act="dauer-eco" aria-label="Dauer-Eco" aria-checked="${on}" ${
      this._admin && sw.state !== "unavailable" ? "" : "disabled"
    }><span></span></button></div>`;
  }

  _rRoom() {
    const room = this._room;
    const draft = this._draft(room);
    const st = this._status(room);
    const now = this._now();
    const edit = this._admin;
    const dirty = this._dirty(room);
    const komfort = this._temp(room, "komfort");
    const valve = this._value(room.valve);
    const modes = { all: "Mo–So gleich", week: "Mo–Fr, Sa, So", each: "Jeder Tag" };
    const tempRow = (which, label, color) => {
      const value = this._temp(room, which);
      const text = temp(value, 1);
      return `<div class="row line"><span><i class="dot" style="background:var(${color})"></i>${label}</span>${
        edit ? this._rStepper(label, text, `data-act="temp" data-which="${which}"`, !Number.isFinite(value)) : `<strong>${text}</strong>`
      }</div>`;
    };
    return `<div class="row"><button class="txt" data-act="rooms">‹ Räume</button>${
      edit && this._rooms.length > 1 ? `<button class="txt" data-act="copy-room">Raum kopieren …</button>` : ""
    }</div>
      <h2 tabindex="-1">${esc(room.name)}</h2>
      <div class="sub">Ist ${temp(st.ist, 1)} · Soll ${temp(st.soll)} · ${st.mode}${
        Number.isFinite(valve) ? ` · Ventil ${Math.round(valve)} %` : ""
      }</div>${this._rReadOnly()}${this._rManual(room, st)}${this._rDauerEco(room)}
      ${
        edit
          ? `<div class="seg" role="group" aria-label="Tagesmodus">${Object.entries(modes)
              .map(([m, text]) => `<button data-act="mode" data-mode="${m}" aria-pressed="${draft.mode === m}">${text}</button>`)
              .join("")}</div>`
          : `<div style="height:14px"></div>`
      }
      <div class="week">${draft.plan
        .map(
          (blocks, d) =>
            `<div class="day"><span class="${d === now.day ? "today" : ""}">${SHORT[d]}</span>${this._bar(blocks, {
              komfort,
              day: d,
              editable: edit,
              now: d === now.day ? now.minute : null,
            })}</div>`,
        )
        .join("")}<div class="axis"><span>0</span><span>6</span><span>12</span><span>18</span><span>24</span></div></div>
      ${
        edit
          ? `<div class="acts"><button data-act="add">+ Block</button>${
              draft.mode === "all" ? "" : `<button data-act="copy-day">Tag kopieren …</button>`
            }</div>`
          : ""
      }
      <h3>Temperaturen des Raums</h3>
      ${tempRow("komfort", "Komfort", "--hp-komfort")}${tempRow("grund", "Eco", "--hp-eco")}
      <div class="sub"><i class="dot" style="background:var(--hp-sonder)"></i>Sonderwert, gilt nur für diesen Block</div>
      ${
        edit
          ? `<div class="save">${this._rMessage()}${
              dirty && this._isManual(room)
                ? `<div class="note"><strong>Der Raum ist gerade manuell verstellt.</strong> Speichern kann die manuelle Einstellung sofort beenden.</div>`
                : ""
            }<div class="row"><button data-act="discard" ${dirty && !this._busy ? "" : "disabled"}>Verwerfen</button>
             <button class="pri" data-act="save" ${dirty && !this._busy ? "" : "disabled"}>${this._busy ? "Speichert …" : "Speichern"}</button></div></div>`
          : ""
      }`;
  }

  _rBlock() {
    const room = this._room;
    const draft = this._draft(room);
    const { day, index, window: w } = this._screen;
    const blocks = draft.plan[day];
    const block = blocks[index];
    const own = blockTemp(block);
    const komfort = this._temp(room, "komfort");
    const pos = (m) => ((m - w.start) / w.span) * 100;
    const visible = blocks
      .map((b, i) => {
        const from = Math.max(b.from, w.start);
        const to = Math.min(b.to, w.start + w.span);
        if (from >= to) return "";
        const value = blockTemp(b) ?? komfort;
        return `<div class="block ${blockTemp(b) === null ? "" : "special"} ${i === index ? "selected" : ""}" style="left:${pos(from)}%;width:${
          ((to - from) / w.span) * 100
        }%"><span class="${Number.isInteger(value) ? "" : "wide"}">${temp(value)}</span></div>`;
      })
      .join("");
    const ticks = w.span / 60 <= 12 ? 5 : 4;
    const axis = Array.from({ length: ticks + 1 }, (_, i) => clock(w.start + (w.span / ticks) * i));
    return `<div class="row"><div><h2 tabindex="-1">${clock(block.from)} – ${clock(block.to)}</h2>
      <div class="sub">${esc(room.name)}, gilt für ${groupName(groupOf(draft.mode, day))}</div></div>
      <button class="txt" data-act="back">Fertig</button></div>
      <div class="bar zoom">${visible}
        <div class="handle from" data-edge="from" style="left:${pos(block.from)}%"></div>
        <div class="handle to" data-edge="to" style="left:${pos(block.to)}%"></div></div>
      <div class="axis">${axis.map((a) => `<span>${a}</span>`).join("")}</div>
      <div class="row line"><span>Start</span>${this._rStepper("Start", clock(block.from), `data-act="edge" data-edge="from"`, false, `data-edge="from"`)}</div>
      <div class="row line"><span>Ende</span>${this._rStepper("Ende", clock(block.to), `data-act="edge" data-edge="to"`, false, `data-edge="to"`)}</div>
      <div class="seg" role="group" aria-label="Temperatur"><button data-act="own" data-own="0" aria-pressed="${own === null}">Komfort (${temp(komfort)})</button>
      <button data-act="own" data-own="1" aria-pressed="${own !== null}" ${Number.isFinite(own ?? komfort) ? "" : "disabled"}>Eigener Wert</button></div>
      ${own === null ? "" : `<div class="row line"><span>Temperatur</span>${this._rStepper("Temperatur", temp(own, 1), `data-act="block-temp"`, !Number.isFinite(own))}</div>`}
      <div class="acts"><button data-act="split" ${splitBlock(blocks, index) ? "" : "disabled"}>Aufteilen</button><button data-act="delete">Löschen</button></div>`;
  }

  _rHead(title, text) {
    return `<button class="txt" data-act="back">‹ Abbrechen</button><h2 tabindex="-1">${title}</h2><p class="sub">${text}</p>`;
  }

  _rTemplate() {
    const { mode } = this._screen;
    const { plan } = this._draft(this._room);
    const target = mode === "all" ? "Mo–So" : "Mo–Fr";
    return `${this._rHead("Welcher Tag ist die Vorlage?", `Die Tage sind verschieden. Der gewählte Tag gilt dann für ${target}.`)}
      ${templates(plan, mode)
        .map(
          (t) => `<button class="pick" data-act="template" data-day="${t.day}">${t.days.map((d) => SHORT[d]).join(", ")}
          ${this._bar(plan[t.day], { cls: "mini", labels: false })}</button>`,
        )
        .join("")}`;
  }

  _rAdd() {
    const draft = this._draft(this._room);
    return `${this._rHead("Für welchen Tag?", "Der neue Block kommt in die größte Lücke.")}
      ${GROUPS[draft.mode]
        .map(
          (g) => `<button class="pick" data-act="add-day" data-day="${g[0]}">${groupName(g)}
          ${this._bar(draft.plan[g[0]], { cls: "mini", labels: false })}</button>`,
        )
        .join("")}`;
  }

  _rCopyDay() {
    const s = this._screen;
    const groups = GROUPS[this._draft(this._room).mode];
    const chip = (g, act, on) => `<button data-act="${act}" data-day="${g[0]}" aria-pressed="${on}">${groupName(g)}</button>`;
    return `${this._rHead("Tag kopieren", "Die Blöcke der Zieltage werden ersetzt.")}
      <h3>Von</h3><div class="acts chips" style="margin:0">${groups.map((g) => chip(g, "copy-source", g[0] === s.source)).join("")}</div>
      <h3>Nach</h3><div class="acts chips" style="margin:0">${groups
        .filter((g) => g[0] !== s.source)
        .map((g) => chip(g, "copy-target", s.targets.includes(g[0])))
        .join("")}</div>
      <div class="acts"><button class="pri" data-act="copy-day-go" ${s.targets.length ? "" : "disabled"}>Kopieren</button></div>`;
  }

  _rCopyRoom() {
    const room = this._room;
    return `${this._rHead(
      `Plan von „${esc(room.name)}“ kopieren nach`,
      "Übernommen werden Zeiten und Sonderwerte, nicht Komfort- und Eco-Temperatur. Du prüfst und speicherst danach im Zielraum.",
    )}
      ${this._rooms
        .filter((r) => r !== room)
        .map((r) => {
          const item = this._items?.[r.scheduleId];
          return `<button class="pick" data-act="copy-room-go" data-room="${r.id}" ${item ? "" : "disabled"}>${esc(r.name)}${
            this._dirty(r) ? ` <span class="sub">(ungespeicherte Änderungen werden ersetzt)</span>` : ""
          }</button>`;
        })
        .join("")}`;
  }
}

if (!customElements.get("heizplan-card")) {
  customElements.define("heizplan-card", HeizplanCard);
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: "heizplan-card",
    name: "Heizplan",
    description: "Heizpläne aus Schedule-Helpern ansehen und bearbeiten",
  });
}
