# Cargo Empire

![Cargo Empire: Deine Spedition. Deine Lkw. Ganz Europa.](bilder/titel.jpg)

Cargo Empire ist ein kostenloses Speditionsspiel für den Browser. Du fängst mit 500.000 € Startgeld und einem Lkw an und baust daraus deine eigene Spedition auf. Eine Spielstunde dauert zwei Minuten, und deine Lkw fahren auch weiter, wenn du gerade nicht im Spiel bist.

**[Jetzt spielen](https://klirrs0n.github.io/kilometerfresser/)** · [Spendier mir einen Kaffee](https://ko-fi.com/pxpaule)

## Das kannst du jetzt schon alles machen

### 🗺️ Karte und Verkehr

- Echte Weltkarte mit 564 Städten in über 120 Ländern auf allen bewohnten Kontinenten, zoombar bis auf Ortsebene
- Fernfahrten rund um die Welt, zwischen den Kontinenten geht der Lkw aufs Schiff
- Umschalten zwischen Straßen, Satellit und Gelände
- Lkw fahren auf echten Straßen, mit Maut und Dieselpreisen je Land, die jeden Spieltag um den echten Preis schwanken
- Echte Verkehrsmeldungen für Deutschland, sonst nachgestellt

### 📦 Aufträge

- Fracht suchen, filtern und passend zum Lkw annehmen
- Touren vorausplanen und Rückfracht finden
- Eilaufträge und feste Verträge mit Stammkunden

### 🚛 Fuhrpark

- Fünf Zugmaschinen und neun Auflieger, einzeln kaufen und kombinieren, dazu Transporter, Zwölftonner und Tandemzug
- Gigaliner mit 25,25 m, nur für Strecken durch freigegebene Länder
- Werkstatt mit Umbauten, zum Beispiel Spritsparreifen oder größerer Tank
- Mitgliedschaft im Pannendienst: schnellere Hilfe und weniger Kosten, wenn ein Lkw liegen bleibt
- Zeit vorspulen, 5-mal oder 20-mal so schnell, außer in einer Gemeinschaftsfirma
- Klick auf einen Lkw auf der Karte: geladene Fracht, Ziel und Ankunft auf einen Blick
- Kleine Meldungsfenster, wenn etwas passiert, zum Beispiel eine Lieferung oder eine Panne
- Lkw nach der letzten Tour ins Depot schicken, dort verkaufen oder gegen einen neuen austauschen
- Lkw benennen, mit eigenem Kennzeichen versehen und in jeder Farbe lackieren

### 🏢 Firma

- Firmensitz frei wählen, vom Einzelunternehmen bis zur AG
- Weitere Standorte eröffnen und ausbauen
- Personal einstellen, per Anzeige sofort neue Leute finden und Werbung schalten
- Lkw für Verträge reservieren, zwischendurch fahren sie auf Wunsch andere Fracht
- Disponent schickt Lkw zur Wartung und setzt bei Krankheit die Reserve ans Steuer, ohne Reserve bucht er eine Aushilfe
- Kilometerzähler für jeden Lkw, mit Tageskilometern
- Zulassungsservice mit Kennzeichen, Farbe und Beschriftung, beim Kauf oder nachträglich
- Eigene Kennzeichenreihe mit Wunschbuchstaben, vorn das Kürzel vom Standort
- Gehälter, Miete und Versicherung werden einmal im Monat abgebucht
- Ruf ohne Obergrenze mit neun Rängen und einer Übersicht aller Regeln
- Dashboard mit Live-Karte, großen Kennzahlen und Warnungen in Rot
- Finanzübersicht, Rechnungen, Kredite und Geldanlage
- 82 Erfolge, jeder mit Geldbonus

### 👥 Zusammen spielen

- Spielerliste und Chat
- Gemeinschaftsfirma mit bis zu acht Leuten
- Freunden im Spiel Geld leihen

Du kannst sofort loslegen, auch ohne Konto. Dann bleibt der Spielstand auf deinem Gerät. Mit einem kostenlosen Konto spielst du auf jedem Gerät weiter und triffst andere Spieler. Eine E-Mail-Adresse ist dafür nicht nötig.

Das Spiel ist noch jung und wird ständig erweitert. Dir fällt etwas auf oder dir fehlt etwas? Schreib es gern in die [Issues](https://github.com/KliRRs0n/kilometerfresser/issues).

## Daten und Technik

Karte © [OpenStreetMap-Mitwirkende](https://www.openstreetmap.org/copyright), Satellitenansicht [EOxCloudless](https://cloudless.eox.at) von EOX IT Services GmbH (enthält veränderte Copernicus-Sentinel-Daten 2016 und 2017, CC BY 4.0), Geländeansicht [OpenTopoMap](https://opentopomap.org) (CC-BY-SA), Grenzen und Straßennetz von Natural Earth, Verkehrsmeldungen für Deutschland von der Autobahn GmbH, Dieselpreise aus dem Weekly Oil Bulletin der EU-Kommission. Außerhalb der EU sind sie geschätzt, Ausgangspunkt ist GlobalPetrolPrices vom 21.12.2026.

Die Konten laufen auf einem Cloudflare Worker mit D1-Datenbank, der Code liegt in `server/`.

Die Fahrzeugbilder in `bilder/` sind mit KI erstellt (Google Gemini) und zeigen keine echten Fahrzeuge.

Jeden Freitag holt GitHub Actions die neuen Dieselpreise (`.github/workflows/dieselpreise.yml`, `server/diesel.py`) und speichert sie in `diesel.json`.
