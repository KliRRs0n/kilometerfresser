# Cargo Empire

Führe deine eigene Spedition quer durch Europa, in echter Zeit. Läuft direkt im Browser, der Spielstand bleibt auf deinem Gerät. Mit einem freiwilligen Konto spielst du auf jedem Gerät weiter.

Spielen: https://klirrs0n.github.io/kilometerfresser/

Unterstützen: https://ko-fi.com/pxpaule

Daten: Karte © [OpenStreetMap-Mitwirkende](https://www.openstreetmap.org/copyright), Satellitenansicht [EOxCloudless](https://cloudless.eox.at) von EOX IT Services GmbH (enthält veränderte Copernicus-Sentinel-Daten 2016 und 2017, CC BY 4.0), Geländeansicht [OpenTopoMap](https://opentopomap.org) (CC-BY-SA), Grenzen und Straßennetz von Natural Earth, Verkehrsmeldungen für Deutschland von der Autobahn GmbH, Dieselpreise aus dem Weekly Oil Bulletin der EU-Kommission. Außerhalb der EU sind sie geschätzt, Ausgangspunkt ist GlobalPetrolPrices vom 21.12.2026.

Die Konten laufen auf einem Cloudflare Worker mit D1-Datenbank, der Code liegt in `server/`.

Die Fahrzeugbilder in `bilder/` sind mit KI erstellt (Google Gemini) und zeigen keine echten Fahrzeuge.

Jeden Freitag holt GitHub Actions die neuen Dieselpreise (`.github/workflows/dieselpreise.yml`, `server/diesel.py`) und speichert sie in `diesel.json`.
