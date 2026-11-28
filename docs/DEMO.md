# Demo: vom Besuch zur belegten Checkliste

## Aktueller klickbarer Prototyp

1. Unter „Prüfen“ den Warmwasser-Konflikt öffnen. Speicherzeichnung und erfundenes Gespräch sind absichtlich als Beispiel markiert.
2. „Antwort klären“: eine oder beide Quellenwerte bestätigen und Rückfrage begründen. Originalquellen bleiben vorhanden.
3. Beim fehlenden Hausanschlusskasten „Beispiel-Foto ergänzen“. Nur dieser Punkt wird belegt; die Fachprüfung des Zählerschranks bleibt offen.
4. Unter „Aufnehmen“ ein eigenes Foto und eine Notiz speichern. Neu laden; Aufnahme muss erhalten sein. Diese Aufnahme wird noch nicht von einer KI analysiert.
5. JSON exportieren. Die Datei enthält Metadaten und Checkliste, nicht die Medien selbst.

## Angestrebte Enddemo

- Problem in einem Satz: Fehlende oder unlesbare Aufnahmen verursachen Rückfragen.
- Ein kurzer Pocket-/Handy-Besuch geht hinein, auch ohne Netz zuverlässig gespeichert.
- Mit Empfang füllt die echte Pipeline die Checkliste mit Quellen.
- Einen fehlenden Beleg ergänzen und einen Konflikt nachvollziehbar auflösen.
- Eigene Testfälle, echte Messergebnisse und mindestens eine Grenze zeigen.

Keine vorbereiteten Antworten als Live-KI ausgeben. Keine beispielhaften Prozentzahlen oder Kosten als Messung verwenden. Eine Offline-Simulation ist kein Netzwerktest.

## Abnahmefälle

- Konsistenter Fall mit vorab notierten Sollantworten.
- Fehlender/unlesbarer Beleg führt nicht zu geratenem Wert.
- Foto und Gespräch scheinen zu widersprechen; beide Quellen bleiben sichtbar.
- Menschliche Korrektur überlebt erneute Analyse.
- Gebaute App startet nach erster Einrichtung ohne Netzwerk; Dateien/Notiz bleiben nach Reload erhalten.
- Speicherfehler wird sichtbar, kein falscher „gespeichert“-Status.

Der automatisierte Domain-Test deckt Korrekturen/Belege/Export ab. Die echte Modellqualität ist erst nach Integration messbar.
