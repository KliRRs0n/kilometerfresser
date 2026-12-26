"""Holt die Dieselpreise der EU-Kommission (Weekly Oil Bulletin) und schreibt diesel.json.

Nur Standardbibliothek. Passt etwas nicht, bricht das Skript ab und die alte Datei bleibt.
"""
import io
import json
import pathlib
import re
import sys
import urllib.request
import xml.etree.ElementTree as ET
import zipfile

URL = "https://energy.ec.europa.eu/document/download/264c2d0f-f161-4ea3-a777-78faae59bea0_en"
FILE = pathlib.Path(__file__).resolve().parent.parent / "diesel.json"
NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
EU = {
    "Austria": "Österreich", "Belgium": "Belgien", "Bulgaria": "Bulgarien", "Croatia": "Kroatien",
    "Czechia": "Tschechien", "Denmark": "Dänemark", "Estonia": "Estland", "Finland": "Finnland",
    "France": "Frankreich", "Germany": "Deutschland", "Greece": "Griechenland", "Hungary": "Ungarn",
    "Ireland": "Irland", "Italy": "Italien", "Latvia": "Lettland", "Lithuania": "Litauen",
    "Luxembourg": "Luxemburg", "Netherlands": "Niederlande", "Poland": "Polen", "Portugal": "Portugal",
    "Romania": "Rumänien", "Slovakia": "Slowakei", "Slovenia": "Slowenien", "Spain": "Spanien",
    "Sweden": "Schweden",
}
# Außerhalb der EU gibt es keine freie Wochenliste: Stand 21.12.2026 (GlobalPetrolPrices),
# danach geschätzt, indem die Preise dem EU-Durchschnitt folgen
BASE_EU = 1.876
OTHERS = {
    "Schweiz": 2.284, "Großbritannien": 2.171, "Norwegen": 2.312, "Türkei": 1.619, "Serbien": 1.925,
    "Bosnien": 1.734, "Nordmazedonien": 1.396, "Albanien": 2.123,
}


def rows(data):
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        shared = ["".join(t.text or "" for t in si.iterfind(".//m:t", NS))
                  for si in ET.fromstring(z.read("xl/sharedStrings.xml")).iterfind("m:si", NS)]
        sheet = ET.fromstring(z.read("xl/worksheets/sheet1.xml"))
    for row in sheet.iterfind(".//m:row", NS):
        out = {}
        for c in row.iterfind("m:c", NS):
            v = c.find("m:v", NS)
            if v is not None and v.text:
                out[re.sub(r"\d", "", c.get("r"))] = shared[int(v.text)] if c.get("t") == "s" else v.text
        yield out


def main():
    req = urllib.request.Request(URL, headers={"User-Agent": "Mozilla/5.0 (weekly price update)"})
    with urllib.request.urlopen(req, timeout=60) as r:
        table = list(rows(r.read(5_000_000)))
    if "Dieselkraftstoff" not in table[0].get("C", ""):
        sys.exit("Spalte C ist nicht mehr Diesel")
    day = table[1].get("A", "")
    if not re.fullmatch(r"20\d\d-\d\d-\d\d", day):
        sys.exit(f"Kein Datum gefunden: {day!r}")
    price = {r["A"].strip(): float(r["C"]) / 1000 for r in table[2:] if r.get("A") and r.get("C")}
    eu = next((p for n, p in price.items() if "EUR27" in n), None)
    missing = [n for n in EU if n not in price]
    if eu is None or len(missing) > 3:
        sys.exit(f"Tabelle unvollständig: EU {eu}, es fehlen {missing}")

    old = json.loads(FILE.read_text("utf-8")) if FILE.exists() else {"stand": "", "preise": {}}
    if day < old["stand"]:
        sys.exit(f"Tabelle vom {day} ist älter als {old['stand']}")
    new = {de: price.get(en, old["preise"].get(de)) for en, de in EU.items()}
    new |= {n: p * eu / BASE_EU for n, p in OTHERS.items()}
    for n, p in [("EU", eu), *new.items()]:
        if p is None or not 0.5 < p < 5:
            sys.exit(f"Unglaubwürdiger Preis: {n} {p}")
    result = {"stand": day, "eu": round(eu, 3), "preise": {n: round(new[n], 3) for n in sorted(new)}}
    FILE.write_text(json.dumps(result, ensure_ascii=False, indent=1) + "\n", "utf-8")
    print(f"Stand {day}, EU {eu:.3f}, Deutschland {new['Deutschland']:.3f}, fehlend: {missing or 'nichts'}")


main()
