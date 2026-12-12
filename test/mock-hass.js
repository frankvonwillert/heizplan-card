// Simuliertes Home Assistant mit erfundenen Räumen. Prüft schedule/update so streng wie das Original.
const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const clone = (v) => JSON.parse(JSON.stringify(v));
const fail = (code, message) => Promise.reject({ code, message });

export const ROOMS = [
  { id: "studio", name: "Studio", floor: "Erdgeschoss" },
  { id: "werkstatt", name: "Werkstatt", floor: "Erdgeschoss" },
  { id: "bibliothek", name: "Bibliothek", floor: "Obergeschoss" },
  { id: "gast", name: "Gästezimmer", floor: "Obergeschoss" },
];

const week = (weekday, sat = weekday, sun = sat) => Object.fromEntries(DAYS.map((d, i) => [d, clone(i < 5 ? weekday : i === 5 ? sat : sun)]));
const b = (from, to, data) => ({ from: `${from}:00`, to: `${to}:00`, ...(data ? { data } : {}) });

export function createHass({ admin = true, dark = false } = {}) {
  const items = {
    heizplan_studio: {
      id: "heizplan_studio",
      name: "Heizplan Studio",
      icon: "mdi:radiator",
      ...week([b("05:30", "09:00"), b("16:00", "18:00", { temperatur: 22, notiz: "bleibt" }), b("21:00", "24:00")]),
    },
    heizplan_werkstatt: { id: "heizplan_werkstatt", name: "Heizplan Werkstatt", ...week([b("07:00", "21:00")], [b("09:00", "18:00")]) },
    heizplan_bibliothek: {
      id: "heizplan_bibliothek",
      name: "Heizplan Bibliothek",
      ...week([b("07:00", "22:00")]),
      wednesday: [b("10:00", "12:00")],
    },
    heizplan_gast: { id: "heizplan_gast", name: "Heizplan Gast", ...week([]) },
  };
  const calls = [];
  const listeners = new Set();
  const hooks = {}; // Tests: hooks.before(type) kann eine Promise oder einen Fehler liefern
  let card = null;
  const limits = { min: 5, max: 25, step: 0.5 };
  const states = {
    "input_boolean.heizung_abwesend": { state: "off", attributes: {} },
    "input_button.heizung_alle_plan_fortsetzen": { state: "unknown", attributes: {} },
  };
  ROOMS.forEach(({ id }, i) => {
    states[`schedule.heizplan_${id}`] = { state: i === 1 ? "on" : "off", attributes: { next_event: "2026-12-10T16:00:00+01:00" } };
    states[`input_number.heizung_${id}_komforttemperatur`] = { state: "21.0", attributes: limits };
    states[`input_number.heizung_${id}_grundtemperatur`] = { state: "18.0", attributes: limits };
    states[`climate.${id}`] = { state: "heat", attributes: { temperature: 18 + i, current_temperature: 19.4 } };
    states[`sensor.${id}_heizung`] = { state: "54.0", attributes: {} };
    states[`input_boolean.heizung_${id}_dauer_eco`] = { state: "off", attributes: {} };
    states[`input_button.heizung_${id}_plan_fortsetzen`] = { state: "unknown", attributes: {} };
    states[`binary_sensor.${id}_overlay`] = { state: "on", attributes: { termination: i === 2 ? "MANUAL" : "TIMER" } };
  });

  const minutes = (t) => {
    const [h, m] = t.split(":").map(Number);
    return h * 60 + m;
  };
  const emit = (item) => listeners.forEach((l) => l([{ change_type: "updated", schedule_id: item.id, item: clone(item) }]));

  const server = {
    items,
    calls,
    hooks,
    attach(element) {
      card = element;
      card.hass = server.hass;
    },
    setState(id, state, attributes) {
      const old = server.hass.states[id];
      const states = { ...server.hass.states, [id]: { state, attributes: attributes ?? old.attributes } };
      server.hass = { ...server.hass, states };
      if (card) card.hass = server.hass;
    },
    /** Änderung durch jemand anderen. silent = das Abo hat sie noch nicht gemeldet. */
    change(id, patch, silent = false) {
      items[id] = { ...items[id], ...patch };
      if (!silent) emit(items[id]);
    },
  };

  server.hass = {
    user: { is_admin: admin },
    themes: { darkMode: dark },
    config: { time_zone: "Europe/Berlin" },
    states,
    connection: {
      subscribeMessage: async (callback) => {
        listeners.add(callback);
        await null;
        callback(Object.values(items).map((item) => ({ change_type: "added", schedule_id: item.id, item: clone(item) })));
        return () => listeners.delete(callback);
      },
    },
    callWS: async (msg) => {
      calls.push(clone(msg));
      await hooks.before?.(msg.type);
      if (msg.type === "schedule/list") return clone(Object.values(items));
      if (msg.type !== "schedule/update") return fail("unknown_command", msg.type);
      if (!admin) return fail("unauthorized", "Unauthorized");
      const { type, schedule_id: id, ...data } = clone(msg);
      if (!items[id]) return fail("not_found", id);
      if (!data.name || ("icon" in data && !data.icon)) return fail("invalid_format", "name/icon");
      const extra = Object.keys(data).filter((k) => !["name", "icon", ...DAYS].includes(k));
      if (extra.length) return fail("invalid_format", `extra keys ${extra}`);
      for (const day of DAYS) {
        data[day] = (data[day] || []).sort((x, y) => (x.from < y.from ? -1 : 1));
        let previous = 0;
        for (const r of data[day]) {
          if (!/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(r.from)) return fail("invalid_format", r.from);
          if (!/^(([01]\d|2[0-3]):[0-5]\d:[0-5]\d|24:00:00)$/.test(r.to)) return fail("invalid_format", r.to);
          if (minutes(r.from) >= minutes(r.to) || minutes(r.from) < previous) return fail("invalid_format", "Overlapping times");
          previous = minutes(r.to);
        }
      }
      items[id] = { id, ...data }; // ersetzt komplett, wie in HA
      emit(items[id]);
      return clone(items[id]);
    },
    callService: async (domain, service, data) => {
      calls.push({ type: `${domain}.${service}`, ...data });
      await hooks.before?.(`${domain}.${service}`);
      if (domain === "input_number") server.setState(data.entity_id, data.value.toFixed(1));
      if (domain === "input_boolean") server.setState(data.entity_id, server.hass.states[data.entity_id].state === "on" ? "off" : "on");
    },
  };
  return server;
}
