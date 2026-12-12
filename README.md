# Heizplan-Karte für Home Assistant

Dashboard-Karte, um Heizpläne aus Schedule-Helpern (Zeitplan) raumweise anzusehen und zu bearbeiten:
Raumübersicht, Wochenansicht, Block-Editor, Tag und Raum kopieren, Schalter „Abwesend“ und „Dauer-Eco“ pro Raum, Knopf „Zurück zum Plan“ bei manuell verstellten Räumen.

Die Karte steuert **keine** Thermostate. Sie ändert nur Helper. Eine eigene Automation muss daraus die
Solltemperaturen setzen.

## Installation

**Marketplace (ab Home Assistant 2026.11):** Einstellungen → Marketplace → Repository per Link hinzufügen
(Adresse dieses Repos, Kategorie Dashboard) → installieren → Seite neu laden. Dafür muss im Marketplace ein
GitHub-Konto verbunden sein. Die Ressource wird automatisch eingetragen.

**Von Hand:** `dist/heizplan-card.js` nach `/config/www/` kopieren und unter Einstellungen → Dashboards →
Ressourcen `/local/heizplan-card.js?v=0.3.0` als JavaScript-Modul eintragen. Bei jedem Update die Zahl hinter
`?v=` erhöhen, sonst zeigen Geräte bis zu 31 Tage die alte Version.

## Konfiguration

```yaml
type: custom:heizplan-card
title: Heizplan
rooms:
  - id: studio
    name: Studio
    floor: Erdgeschoss
  - id: gast
    name: Gästezimmer
    floor: Obergeschoss
```

Aus `id` werden die Entitäten abgeleitet. Jede lässt sich pro Raum überschreiben:

| Option | Standard | Zweck |
|---|---|---|
| `schedule` | `schedule.heizplan_<id>` | Zeitplan, Blöcke = Komfortzeiten |
| `schedule_id` | Teil hinter `schedule.` | interne ID des Helpers, nur nötig, wenn die Entität umbenannt wurde |
| `comfort` | `input_number.heizung_<id>_komforttemperatur` | gilt in den Blöcken |
| `eco` | `input_number.heizung_<id>_grundtemperatur` | gilt außerhalb |
| `climate` | `climate.<id>` | Anzeige Ist und Soll |
| `valve` | `sensor.<id>_heizung` | Anzeige Ventilöffnung |
| `overlay` | `binary_sensor.<id>_overlay` | Anzeige „manuell“: an und `termination` ist nicht `TIMER` |
| `eco_switch` | `input_boolean.heizung_<id>_dauer_eco` | Schalter „Dauer-Eco“; fehlt der Helper, zeigt die Karte keinen Schalter |
| `resume_button` | `input_button.heizung_<id>_plan_fortsetzen` | Knopf „Zurück zum Plan“; fehlt der Helper, gibt es keinen Knopf |

Für die ganze Karte: `title`, `away_entity` (Standard `input_boolean.heizung_abwesend`) und `resume_all_entity`
(Standard `input_button.heizung_alle_plan_fortsetzen`, Knopf „Alle zurück zum Plan“).

„Dauer-Eco“ ändert den Zeitplan nicht. Die Automation muss den Schalter auswerten: an = Raum auf Eco-Temperatur,
egal was der Plan sagt. Ebenso „Zurück zum Plan“: Die Karte drückt nur den Knopf-Helper, die Automation setzt
den Raum dann sofort auf den Planwert und beendet dabei eine manuelle Verstellung.

Ein Block kann in seinen Zusatzdaten `temperatur` enthalten. Dieser Wert ersetzt dort die Komforttemperatur.

Farben lassen sich im Theme mit `heizplan-komfort`, `heizplan-sonder` und `heizplan-eco` ändern.

## Rechte

`schedule/update` verlangt in Home Assistant Administratorrechte, Lesen nicht (geprüft im Quellcode von 2026.12.1,
`helpers/collection.py`). Benutzer ohne Adminrechte sehen deshalb alles, können aber nichts ändern.

## So wird gespeichert

1. Änderungen landen in einem Entwurf im Browser. Nur „Abwesend“, „Dauer-Eco“ und „Zurück zum Plan“ wirken sofort.
2. „Speichern“ liest den Zeitplan frisch. Wurde er seit dem Öffnen woanders geändert, schreibt die Karte nichts und fragt nach.
3. `schedule/update` ersetzt den ganzen Helper. Die Karte sendet darum immer Name, Icon und alle 7 Tage samt Zusatzdaten.
4. Sie liest den Zeitplan zurück, vergleicht ihn und schreibt danach nur geänderte Temperaturen.

Erlaubt sind im Code genau vier Schreibzugriffe: `schedule/update`, `input_number.set_value`, `input_boolean.toggle`,
`input_button.press`.

## Entwicklung

Kein Build-Schritt, keine Abhängigkeiten. `test/serve.ps1` starten, dann im Browser öffnen:

- `http://localhost:8766/test/` führt die Tests aus
- `http://localhost:8766/test/demo.html` zeigt die Karte mit erfundenen Räumen (`?dark=1` dunkel, `?user=1` ohne Adminrechte)
