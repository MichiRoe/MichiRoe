# Motorklang

Motorsound-Simulator fürs iPhone im Elektroauto, abgestimmt auf den Kia EV6 GT. Läuft als Webseite in Safari, ohne App Store.

- **Probelauf:** Gas- und Bremspedal auf dem Display, ohne Sensoren.
- **Fahrt:** GPS liefert das Tempo, der Bewegungssensor die schnelle Reaktion. Daraus werden Gang, Drehzahl und Last berechnet.
- Der Klang wird live berechnet (keine Aufnahmen) und als normaler Medienton über CarPlay, USB oder Bluetooth ausgegeben.

Safari gibt die Sensoren nur auf einer HTTPS-Seite frei, z. B. über GitHub Pages (Settings → Pages → Deploy from a branch → diesen Branch, `/ (root)`).

| Datei | Inhalt |
| --- | --- |
| `engine.js` | Motorprofile und Klangsynthese |
| `drive.js` | Sensorfusion, Fahrzeugdaten, virtuelles Getriebe |
| `app.js`, `index.html` | Oberfläche, Ton, Sensorabfrage |
| `test.js` | `node test.js` prüft Klang, Sensorfusion und Getriebe |

Nicht während der Fahrt bedienen. Das angezeigte Tempo ist geschätzt.
