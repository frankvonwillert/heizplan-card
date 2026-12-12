import * as L from "../dist/heizplan-card.js";
import { createHass, ROOMS } from "./mock-hass.js";

const results = [];
const eq = (actual, expected, text = "") => {
  const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a !== e) throw new Error(`${text} erwartet ${e}, erhalten ${a}`);
};
const ok = (value, text) => {
  if (!value) throw new Error(text);
};
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const B = (from, to, temperatur) => ({ from: from * 60, to: to * 60, ...(temperatur ? { data: { temperatur } } : {}) });

const tests = {
  "Zeiten hin und zurück, auch 24:00 und Sekunden": () => {
    for (const t of ["00:00:00", "07:15:00", "23:59:59", "24:00:00"]) eq(L.toTime(L.toMinutes(t)), t);
  },
  "Unveränderter Plan ergibt identische Daten, samt Icon und Zusatzdaten": () => {
    const item = createHass().items.heizplan_studio;
    const { schedule_id, ...data } = L.buildUpdate(item, L.parsePlan(item));
    const sort = (o) => JSON.stringify(Object.entries(o).sort());
    eq(sort({ id: schedule_id, ...data }), sort(item));
  },
  "Überlappung wird vor dem Schreiben abgelehnt": () => {
    const plan = [[B(7, 10), B(9, 12)], [], [], [], [], [], []];
    ok(L.validatePlan(plan).includes("überlappen"), "nicht erkannt");
    plan[0] = [B(7, 10), B(10, 12)];
    eq(L.validatePlan(plan), null, "angrenzend");
  },
  "Tagesmodus wird erkannt": () => {
    const { items } = createHass();
    eq(["studio", "werkstatt", "bibliothek", "gast"].map((r) => L.detectMode(L.parsePlan(items[`heizplan_${r}`]))), ["all", "week", "each", "all"]);
  },
  "Gröberer Modus übernimmt den Vorlagentag": () => {
    const plan = L.parsePlan(createHass().items.heizplan_bibliothek);
    eq(L.templates(plan, "week").map((t) => t.days), [[0, 1, 3, 4], [2]]);
    const result = L.applyMode(plan, "week", 2);
    eq(result[0], [B(10, 12)]);
    eq(result[5], [B(7, 22)], "Samstag bleibt");
  },
  "Kanten stoppen am Nachbarn und bei 15 Minuten": () => {
    const day = [B(6, 8), B(10, 12), B(14, 16)];
    eq(L.setEdge(day, 1, "from", 60)[1].from, 480);
    eq(L.setEdge(day, 1, "to", 1200)[1].to, 840);
    eq(L.setEdge(day, 1, "from", 1200)[1].from, 705);
    eq(L.setEdge(day, 2, "to", 9999)[2].to, 1440);
    eq([L.stepTime(430, 1), L.stepTime(430, -1), L.stepTime(435, -1)], [435, 420, 420]);
  },
  "Block einfügen, voller Tag hat keinen Platz": () => {
    eq(L.insertBlock([], null).blocks, [B(11, 13)]);
    eq(L.insertBlock([B(0, 12), B(13, 24)], 750).blocks[1], B(12, 13));
    eq(L.insertBlock([B(0, 24)], null), null);
    eq(L.insertBlock([], 1439).blocks, [B(22, 24)]);
  },
  "Aufteilen und Sonderwert behalten Zusatzdaten": () => {
    const day = [{ from: 960, to: 1080, data: { temperatur: 22, notiz: "x" } }];
    const split = L.splitBlock(day, 0);
    eq(split.map((x) => [x.from, x.to, x.data.temperatur]), [[960, 1020, 22], [1020, 1080, 22]]);
    eq(L.setBlockTemp(day, 0, null)[0].data, { notiz: "x" });
    ok(!("data" in L.setBlockTemp([B(1, 2, 22)], 0, null)[0]), "leeres data muss weg");
    eq(L.splitBlock([{ from: 0, to: 15 }], 0), null);
  },
  "Nächster Wechsel überspringt Nahtstellen ohne Temperaturänderung": () => {
    const plan = Array.from({ length: 7 }, () => [B(0, 6), B(22, 24)]);
    eq(L.nextChange(plan, 3, 23 * 60, 21, 18), { day: 4, minute: 360, offset: 1, temp: 18 });
    eq(L.nextChange(Array.from({ length: 7 }, () => []), 0, 0, 21, 18), null);
    eq(L.nextChange(Array.from({ length: 7 }, () => [B(0, 24)]), 0, 0, 21, 18), null);
    eq(L.nextChange([[B(5, 6)], [], [], [], [], [], []], 0, 720, 21, 18).offset, 7, "nächste Woche");
  },
  "Zeitzone kommt von HA": () => {
    eq(L.localTime(new Date("2026-12-10T23:30:00Z"), "Europe/Berlin"), { day: 4, minute: 30 });
  },
};

/* Bedienung in der echten Karte */
async function open(options, room = "studio") {
  const server = createHass(options);
  const card = document.createElement("heizplan-card");
  card.setConfig({ rooms: ROOMS });
  document.getElementById("stage").replaceChildren(card);
  server.attach(card);
  await tick();
  const $ = (s) => card.shadowRoot.querySelector(s);
  const click = async (s) => {
    ok($(s), `${s} fehlt`);
    $(s).click();
    await tick();
  };
  const writes = () => server.calls.filter((c) => c.type !== "schedule/list");
  if (room) {
    await click(`[data-room=${room}]`);
    if ($("[data-act=discard]:not(:disabled)")) await click("[data-act=discard]");
  }
  return { server, card, $, click, writes, text: () => $("ha-card").textContent };
}

Object.assign(tests, {
  "Übersicht zeigt alle Modi und Hinweise": async () => {
    const { server, text } = await open({}, null);
    for (const t of ["🔥 Komfort", "🌙 Eco", "✋ manuell", "manuell bis", "kein Wechsel"]) ok(text().includes(t), `${t} fehlt`);
    server.setState("input_boolean.heizung_abwesend", "on");
    ok(text().includes("✈️ abwesend"), "abwesend fehlt");
    server.setState("climate.studio", "unavailable", {});
    ok(text().includes("nicht erreichbar"), "nicht erreichbar fehlt");
  },
  "Bearbeiten schreibt erst beim Speichern, dann alle 7 Tage": async () => {
    const { server, $, click, writes, text } = await open();
    await click('[data-act=block][data-day="2"][data-index="1"]');
    await click("[data-act=edge][data-edge=from][data-dir='-1']");
    await click("[data-act=block-temp][data-dir='1']");
    await click("[data-act=back]");
    await click("[data-act=temp][data-which=komfort][data-dir='1']");
    eq(writes(), [], "vor dem Speichern");
    await click("[data-act=save]");
    eq(writes().map((c) => c.type), ["schedule/update", "input_number.set_value"]);
    const item = server.items.heizplan_studio;
    eq([item.name, item.icon], ["Heizplan Studio", "mdi:radiator"]);
    for (const d of L.DAYS) eq(item[d][1], { from: "15:45:00", to: "18:00:00", data: { temperatur: 22.5, notiz: "bleibt" } }, d);
    eq(writes()[1].value, 21.5);
    ok(text().includes("Gespeichert."), "Meldung fehlt");
    ok($("[data-act=save]").disabled, "Speichern muss wieder aus sein");
  },
  "Verwerfen stellt den alten Stand her": async () => {
    const { $, click, writes } = await open();
    await click('[data-act=block][data-day="0"][data-index="0"]');
    await click("[data-act=delete]");
    eq(L.parsePlan({}).length, 7);
    ok(!$('[data-day="0"][data-index="2"]'), "nicht gelöscht");
    await click("[data-act=discard]");
    ok($('[data-day="0"][data-index="2"]'), "nicht wiederhergestellt");
    eq(writes(), []);
  },
  "Fremde Änderung stoppt das Speichern": async () => {
    const { server, click, writes, text } = await open();
    await click('[data-act=block][data-day="0"][data-index="0"]');
    await click("[data-act=delete]");
    server.change("heizplan_studio", { friday: [] }, true);
    await click("[data-act=save]");
    eq(writes(), [], "trotz Konflikt geschrieben");
    ok(text().includes("woanders geändert"), "Hinweis fehlt");
    await click("[data-act=overwrite]");
    eq(writes().length, 1);
    eq(server.items.heizplan_studio.friday.length, 2);
  },
  "Live-Änderung erscheint, solange nichts bearbeitet ist": async () => {
    const { server, $ } = await open();
    server.change("heizplan_studio", { friday: [] });
    ok(!$('[data-act=block][data-day="4"]'), "Freitag nicht aktualisiert");
    eq($("[data-mode=each]").getAttribute("aria-pressed"), "true", "Modus");
  },
  "Teilfehler: Plan gespeichert, Temperatur bleibt im Entwurf": async () => {
    const { server, $, click, text } = await open();
    await click('[data-act=block][data-day="0"][data-index="0"]');
    await click("[data-act=delete]");
    await click("[data-act=temp][data-which=grund][data-dir='1']");
    server.hooks.before = (type) => type === "input_number.set_value" && Promise.reject({ message: "Testfehler" });
    await click("[data-act=save]");
    ok(text().includes("Schon gespeichert: Zeitplan.") && text().includes("Testfehler"), "Meldung fehlt");
    server.hooks.before = null;
    server.calls.length = 0;
    await click("[data-act=save]");
    eq(server.calls.map((c) => c.type), ["input_number.set_value"], "nur der Rest");
    ok($("[data-act=save]").disabled, "noch ungespeichert");
  },
  "Doppeltes Tippen auf Speichern schreibt einmal": async () => {
    const { server, $, click, writes } = await open();
    await click('[data-act=block][data-day="0"][data-index="0"]');
    await click("[data-act=delete]");
    server.hooks.before = () => tick(30);
    $("[data-act=save]").click();
    $("[data-act=save]").click();
    await tick(250);
    eq(writes().length, 1);
  },
  "Nicht-Admins: nur Anzeige": async () => {
    const { $, card, text, writes } = await open({ admin: false });
    ok(text().includes("Nur Anzeige"), "Hinweis fehlt");
    for (const a of ["save", "add", "temp", "mode", "block", "add-at", "copy-room", "resume-all"]) ok(!$(`[data-act=${a}]`), `${a} sichtbar`);
    ok(card.shadowRoot.querySelectorAll(".block").length === 21, "Plan fehlt");
    ok($("[data-act=dauer-eco]").disabled, "Dauer-Eco bedienbar");
    $("[data-act=rooms]").click();
    ok($("[data-act=away]").disabled, "Abwesend bedienbar");
    eq(writes(), []);
  },
  "Dauer-Eco schaltet sofort und lässt den Plan in Ruhe": async () => {
    const { server, $, click, writes, text } = await open();
    const before = JSON.stringify(server.items.heizplan_studio);
    eq($("[data-act=dauer-eco]").getAttribute("aria-checked"), "false");
    await click("[data-act=dauer-eco]");
    eq(writes(), [{ type: "input_boolean.toggle", entity_id: "input_boolean.heizung_studio_dauer_eco" }]);
    eq($("[data-act=dauer-eco]").getAttribute("aria-checked"), "true");
    ok(text().includes("🌙 Dauer-Eco"), "Modus fehlt");
    eq(JSON.stringify(server.items.heizplan_studio), before, "Plan verändert");
    await click("[data-act=rooms]");
    ok(text().includes("bis „Dauer-Eco“ aus ist"), "Hinweis in der Übersicht fehlt");
    ok($("[data-room=studio] .bar.paused"), "Leiste nicht gedimmt");
  },
  "Ohne Schalter in HA kein Dauer-Eco": async () => {
    const { server, card, $, click } = await open({}, null);
    const states = { ...server.hass.states };
    delete states["input_boolean.heizung_studio_dauer_eco"];
    server.hass = { ...server.hass, states };
    server.attach(card);
    await click("[data-room=studio]");
    ok(!$("[data-act=dauer-eco]"), "Schalter sichtbar");
  },
  "Zurück zum Plan: Knopf nur bei manuellem Raum, drückt nur den Helper": async () => {
    const { server, $, click, writes, text } = await open({}, "bibliothek");
    ok(text().includes("Manuell verstellt"), "Hinweis fehlt");
    await click("[data-act=resume]");
    eq(writes(), [{ type: "input_button.press", entity_id: "input_button.heizung_bibliothek_plan_fortsetzen" }]);
    ok(text().includes("Plan wird übernommen"), "Rückmeldung fehlt");
    await click("[data-act=rooms]");
    await click("[data-room=studio]");
    ok(!$("[data-act=resume]"), "Knopf bei nicht manuellem Raum");
  },
  "Alle zurück zum Plan nur, wenn ein Raum manuell ist": async () => {
    const { server, $, click, writes, text } = await open({}, null);
    ok(text().includes("Alle zurück zum Plan (1)"), "Sammelknopf fehlt");
    await click("[data-act=resume-all]");
    eq(writes(), [{ type: "input_button.press", entity_id: "input_button.heizung_alle_plan_fortsetzen" }]);
    server.setState("binary_sensor.bibliothek_overlay", "on", { termination: "TIMER" });
    ok(!$("[data-act=resume-all]"), "Sammelknopf ohne manuellen Raum");
  },
  "Ohne Knopf-Helper kein Zurück-Knopf": async () => {
    const { server, card, $, click } = await open({}, null);
    const states = { ...server.hass.states };
    delete states["input_button.heizung_alle_plan_fortsetzen"];
    delete states["input_button.heizung_bibliothek_plan_fortsetzen"];
    server.hass = { ...server.hass, states };
    server.attach(card);
    await tick();
    ok(!$("[data-act=resume-all]"), "Sammelknopf sichtbar");
    await click("[data-room=bibliothek]");
    ok(!$("[data-act=resume]"), "Knopf sichtbar");
    ok($("ha-card").textContent.includes("Manuell verstellt"), "Hinweis fehlt trotzdem");
  },
  "Modus wechseln fragt nach der Vorlage": async () => {
    const { server, click, card } = await open({}, "bibliothek");
    await click("[data-mode=all]");
    eq(card.shadowRoot.querySelectorAll("[data-act=template]").length, 2);
    await click('[data-act=template][data-day="2"]');
    await click("[data-act=save]");
    for (const d of L.DAYS) eq(server.items.heizplan_bibliothek[d], [{ from: "10:00:00", to: "12:00:00" }], d);
  },
  "Tag kopieren": async () => {
    const { server, click, $ } = await open({}, "werkstatt");
    await click("[data-act=copy-day]");
    await click('[data-act=copy-source][data-day="0"]');
    await click('[data-act=copy-target][data-day="6"]');
    await click("[data-act=copy-day-go]");
    ok(!$("[data-act=save]").disabled, "nichts geändert");
    await click("[data-act=save]");
    eq(server.items.heizplan_werkstatt.sunday, [{ from: "07:00:00", to: "21:00:00" }]);
    eq(server.items.heizplan_werkstatt.saturday, [{ from: "09:00:00", to: "18:00:00" }]);
  },
  "Raum kopieren schreibt nur den Zielraum, erst nach Speichern": async () => {
    const { server, click, writes } = await open();
    await click("[data-act=copy-room]");
    await click("[data-act=copy-room-go][data-room=gast]");
    eq(writes(), []);
    await click("[data-act=save]");
    eq(writes().map((c) => c.schedule_id), ["heizplan_gast"]);
    eq(server.items.heizplan_gast.name, "Heizplan Gast");
    eq(server.items.heizplan_gast.monday, server.items.heizplan_studio.monday);
  },
  "Andere Schreibzugriffe sind gesperrt": async () => {
    const { card, writes } = await open();
    for (const action of ["climate.set_temperature", "tado.set_climate_timer", "schedule/delete", "schedule/create"]) {
      let blocked = false;
      await card._write(action, {}).catch(() => (blocked = true));
      ok(blocked, `${action} nicht gesperrt`);
    }
    eq(writes(), []);
  },
  "Namen werden nicht als HTML ausgeführt": async () => {
    const { card, $ } = await open({}, null);
    card.setConfig({ rooms: [{ id: "studio", name: "<img src=x>" }] });
    ok(!$("img"), "HTML eingeschleust");
  },
});

const list = document.getElementById("results");
for (const [name, run] of Object.entries(tests)) {
  let error = null;
  try {
    await run();
  } catch (e) {
    error = e.message || String(e);
  }
  results.push({ name, error });
  const li = document.createElement("li");
  li.textContent = `${error ? "FEHLER" : "ok"}: ${name}${error ? ` (${error})` : ""}`;
  list.append(li);
}
document.getElementById("stage").replaceChildren();
window.testResults = { total: results.length, failed: results.filter((r) => r.error) };
document.title = window.testResults.failed.length ? "Fehler" : "Alle Tests ok";
