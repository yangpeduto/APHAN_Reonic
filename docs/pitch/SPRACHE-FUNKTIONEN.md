# Was die Sprachfunktion kann (für Pitch und 2-Minuten-Video)

Stand 29.11.2026, Live-Branch `ui/recording-in-background`. Kurzfassung zum Vorzeigen, keine Spezifikation.

## In einem Satz

Der Berater redet ganz normal mit dem Kunden; die App hört mit, hakt Fragen mit wörtlichem Beleg ab, springt zur nächsten Frage und meldet sich nur, wenn etwas unsicher, widersprüchlich oder unplausibel ist.

## Was sie kann

| Fähigkeit                          | Was man sieht                                                                                                                 | Demo-Satz                                                                                       |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| **Sofort abhaken**                 | Antwort wird ca. 1 s nach Satzende abgehakt, Karte springt zur nächsten Frage, kurz „✓ Geburtsdatum: 16.06.2006 · Rückgängig“ | „Ja, 16.06.2006.“                                                                               |
| **Nebenbei beantwortete Fragen**   | Auch Fragen, die gerade nicht gestellt wurden, werden mit abgehakt                                                            | „Kein Denkmalschutz, Gerüst geht vorne, umsetzen in zwei bis drei Monaten.“ hakt drei Punkte ab |
| **Wörtlicher Beleg**               | Jeder Haken hat ein Zitat mit Zeitstempel, antippen spielt die Stelle ab                                                      | Ton-Symbol „01:20“ in der Checkliste                                                            |
| **Unsicher erkannt**               | „ich glaube“, „ungefähr“, „oder so“ wird nur Vorschlag (gestrichelt), zählt nicht als erledigt                                | „Ich denke, so 3 m.“                                                                            |
| **Heikle Werte**                   | Hauptsicherung, Abstände/Maße, Zählerschrank-Tausch, Dacheindeckung brauchen immer ein OK                                     | „Die Hauptsicherung hat 63 Ampere.“                                                             |
| **Rücknahme verstanden**           | „doch nicht“, „Moment, falsch“ setzt den Haken sofort zurück auf gestrichelt                                                  | „Ja, 16.06.2006. Ja, nee, doch nicht.“                                                          |
| **Widerspruch zu Foto**            | Sagt der Kunde etwas anderes als das Foto zeigt, bleiben beide Quellen sichtbar und der Berater entscheidet                   | Foto Warmwasserspeicher, Kunde sagt Durchlauferhitzer                                           |
| **Unplausibel erkannt**            | Absurde Werte, falsche Einheiten und ungültige Daten bekommen „!“ und „nachfragen“ statt Haken                                | „250.000 kWh im Jahr.“, „1 Stunde“ auf die kWp-Frage, „31.02.1985“                              |
| **Eigene Frage ist keine Antwort** | Was der Fragende selbst an seine Frage anhängt, wird nie abgehakt                                                             | „Welche Anlagengröße ist gewünscht? Bei 1 Stunde.“                                              |
| **Kostenrisiko**                   | Belegte Antwort mit Zusatzkosten bekommt ein kleines €, ein Tipp auf „Im Angebot eingeplant“ erledigt es                      | Zählerschrank „Ja“: 2.500 bis 4.500 € einplanen                                                 |
| **Wer spricht**                    | Berater und Kunde werden getrennt; bei „eigene Notizen“ ist alles Berater                                                     | Verlauf zeigt „Kunde“ / „Berater“                                                               |
| **Diktat ins Feld**                | Mikrofon an jedem Eingabefeld; Diktat landet nie im Gesprächsverlauf und hakt nichts ab                                       | „Raum verschlossen, Schlüssel beim Nachbarn.“                                                   |
| **Vorab abhaken**                  | ✓ auf der Fragekarte: „Beleg folgt“; findet sich bis zum Ende kein Zitat, steht ehrlich „Beleg im Ton fehlt“                  | ✓ tippen, später antwortet der Kunde                                                            |
| **Offline**                        | Ohne Netz wird weiter aufgenommen und lokal gespeichert, bei Verbindung in einem Durchgang ausgewertet                        | Schalter „Offline“, dann „Online“                                                               |

## Wie gut (gemessen, nicht geschätzt)

- Text liegt vor bis Haken: unter 0,1 s (deterministische Erkennung), die KI prüft danach im Hintergrund in 2 bis 4 s und darf korrigieren.
- Gesprochene kurze Antwort bis Haken und nächste Frage: ca. 1,0 bis 1,4 s nach Satzende (Chrome mit eingespielten Stimmen gemessen; Safari mit echtem Mikrofon noch selbst prüfen).
- Kein Haken ohne wörtliches Zitat; Stille oder Rauschen erzeugen keinen Eintrag; menschliche Korrekturen werden nie überschrieben; Foto-Punkte und Unterschriften werden nie per Sprache gefüllt.

## Ehrliche Grenzen

- Spracherkennung kann sich verhören (gemessen: „63 Aupe“ statt „63 Ampere“); dann übernimmt die KI-Prüfung, etwa 4 bis 5 s.
- Sprecher-Trennung ist nicht perfekt bei sehr kurzen Antworten („Nein.“).
- Nur 3 gleichzeitige Spracherkennungen beim Partner Gradium.

## Technik in einer Zeile

Mikrofon → Satzende-Erkennung im Browser → Gradium STT (gestreamt) → sofortige Regel-Erkennung → Gemini prüft im Hintergrund → Verifier verlangt wörtliches Zitat. Details: [`../README.md`](../README.md) Abschnitt 4.
