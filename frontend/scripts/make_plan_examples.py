"""Write the example plan spreadsheets and the blank template to public/examples/.

    python scripts/make_plan_examples.py          # needs: pip install openpyxl requests

Every location is a public place (museum, library, park, campus, civic building), never a
home. Coordinates are looked up once on OpenStreetMap (Nominatim) and kept in
scripts/plan_example_locations.json, so later runs work offline and give the same files.
Edit EXAMPLES below and re-run to change an example.
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import requests
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.worksheet.datavalidation import DataValidation

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "examples"
CACHE = Path(__file__).with_name("plan_example_locations.json")

# (name shown in the app, street address). Coordinates: the place's name is looked up first
# ("<name>, <city>"), then the street address.
EXAMPLES = [
    {
        "file": "KansasCity_truck_only.xlsx",
        "city": "Kansas City, Missouri",
        "mission": "Kansas City — truck only",
        "description": "One gas truck, no drones: every customer is served by the truck.",
        "depot": ("Union Station", "30 West Pershing Road, Kansas City, MO 64108"),
        "customers": [
            ("Nelson-Atkins Museum of Art", "4525 Oak Street, Kansas City, MO 64111"),
            ("Kansas City Public Library Central Library", "14 West 10th Street, Kansas City, MO 64105"),
            ("Kauffman Center for the Performing Arts", "1601 Broadway Boulevard, Kansas City, MO 64108"),
            ("Country Club Plaza", "4750 Broadway Boulevard, Kansas City, MO 64112"),
            ("Crown Center", "2450 Grand Boulevard, Kansas City, MO 64108"),
            ("National WWI Museum and Memorial", "2 Memorial Drive, Kansas City, MO 64108"),
            ("City Market", "20 East 5th Street, Kansas City, MO 64106"),
            ("American Jazz Museum", "1616 East 18th Street, Kansas City, MO 64108"),
        ],
        "fleet": [("Truck 1", "gas", 0)],
        "hazards": [],
    },
    {
        "file": "StLouis_1truck_1drone.xlsx",
        "city": "St. Louis, Missouri",
        "mission": "St. Louis — 1 truck + 1 drone",
        "description": "One gas truck carrying one drone.",
        "depot": ("St. Louis Union Station", "1820 Market Street, St. Louis, MO 63103"),
        "customers": [
            ("Saint Louis Art Museum", "1 Fine Arts Drive, St. Louis, MO 63110"),
            ("Missouri History Museum", "5700 Lindell Boulevard, St. Louis, MO 63112"),
            ("City Museum", "750 North 16th Street, St. Louis, MO 63103"),
            ("Saint Louis University", "1 North Grand Boulevard, St. Louis, MO 63103"),
            ("St. Louis Public Library Central Library", "1301 Olive Street, St. Louis, MO 63103"),
            ("Missouri Botanical Garden", "4344 Shaw Boulevard, St. Louis, MO 63110"),
            ("Soulard Farmers Market", "730 Carroll Street, St. Louis, MO 63104"),
            ("Old Courthouse", "11 North 4th Street, St. Louis, MO 63102"),
            ("Saint Louis Science Center", "5050 Oakland Avenue, St. Louis, MO 63110"),
        ],
        "fleet": [("Truck 1", "gas", 1)],
        "hazards": [],
    },
    {
        "file": "Austin_1truck_3drones.xlsx",
        "city": "Austin, Texas",
        "mission": "Austin — 1 truck + 3 drones",
        "description": "One gas truck carrying three drones; no drone flights over the stadium.",
        "depot": ("Austin Central Library", "710 West Cesar Chavez Street, Austin, TX 78701"),
        "customers": [
            ("Texas State Capitol", "1100 Congress Avenue, Austin, TX 78701"),
            ("Blanton Museum of Art", "200 East Martin Luther King Jr Boulevard, Austin, TX 78712"),
            ("Bullock Texas State History Museum", "1800 Congress Avenue, Austin, TX 78701"),
            ("Zilker Botanical Garden", "2220 Barton Springs Road, Austin, TX 78746"),
            ("Barton Springs Pool", "2201 William Barton Drive, Austin, TX 78746"),
            ("Austin City Hall", "301 West 2nd Street, Austin, TX 78701"),
            ("Austin Convention Center", "500 East Cesar Chavez Street, Austin, TX 78701"),
            ("Republic Square", "422 Guadalupe Street, Austin, TX 78701"),
            ("Texas Governor's Mansion", "1010 Colorado Street, Austin, TX 78701"),
            ("Elisabet Ney Museum", "304 East 44th Street, Austin, TX 78751"),
            ("Harry Ransom Center", "300 West 21st Street, Austin, TX 78712"),
        ],
        "fleet": [("Truck 1", "gas", 3)],
        "hazards": [("Darrell K Royal Texas Memorial Stadium", "2139 San Jacinto Boulevard, Austin, TX 78712", 350)],
    },
    {
        "file": "Chicago_3trucks_drones.xlsx",
        "city": "Chicago, Illinois",
        "mission": "Chicago — 3 trucks, 2 drones each",
        "description": "Two gas trucks and one electric truck, each carrying two drones.",
        "depot": ("Chicago Union Station", "225 South Canal Street, Chicago, IL 60606"),
        "customers": [
            ("Art Institute of Chicago", "111 South Michigan Avenue, Chicago, IL 60603"),
            ("Field Museum", "1400 South DuSable Lake Shore Drive, Chicago, IL 60605"),
            ("Shedd Aquarium", "1200 South DuSable Lake Shore Drive, Chicago, IL 60605"),
            ("Adler Planetarium", "1300 South DuSable Lake Shore Drive, Chicago, IL 60605"),
            ("Harold Washington Library Center", "400 South State Street, Chicago, IL 60605"),
            ("Navy Pier", "600 East Grand Avenue, Chicago, IL 60611"),
            ("Chicago Cultural Center", "78 East Washington Street, Chicago, IL 60602"),
            ("Museum of Contemporary Art Chicago", "220 East Chicago Avenue, Chicago, IL 60611"),
            ("Lincoln Park Zoo", "2001 North Clark Street, Chicago, IL 60614"),
            ("Chicago History Museum", "1601 North Clark Street, Chicago, IL 60614"),
            ("Garfield Park Conservatory", "300 North Central Park Avenue, Chicago, IL 60624"),
            ("National Museum of Mexican Art", "1852 West 19th Street, Chicago, IL 60608"),
            ("Chinatown Branch Library", "2100 South Wentworth Avenue, Chicago, IL 60616"),
            ("Union Park", "1501 West Randolph Street, Chicago, IL 60607"),
            ("University of Illinois Chicago", "601 South Morgan Street, Chicago, IL 60607"),
        ],
        "fleet": [("Truck 1", "gas", 2), ("Truck 2", "gas", 2), ("Truck 3", "electric", 2)],
        "hazards": [("Soldier Field", "1410 Special Olympics Drive, Chicago, IL 60605", 350)],
    },
]


def geocode(name: str, city: str, address: str, cache: dict) -> tuple[float, float]:
    key = f"{name}, {city}"
    if key in cache:
        return tuple(cache[key])
    for q in [key, address]:
        time.sleep(1.1)  # Nominatim usage policy: at most one request per second
        r = requests.get(
            "https://nominatim.openstreetmap.org/search",
            params={"q": q, "format": "json", "limit": 1, "countrycodes": "us"},
            headers={"User-Agent": "routepearl-example-generator"},
            timeout=30,
        )
        r.raise_for_status()
        hits = r.json()
        if hits:
            lat, lon = round(float(hits[0]["lat"]), 6), round(float(hits[0]["lon"]), 6)
            cache[key] = [lat, lon]
            CACHE.write_text(json.dumps(cache, indent=1, sort_keys=True))
            return lat, lon
    raise SystemExit(f"not found: {name} / {address}")


HEAD = Font(bold=True, color="FFFFFF")
HEAD_FILL = PatternFill("solid", fgColor="1F4E79")
NOTE = Font(italic=True, color="666666")


def sheet(wb: Workbook, title: str, header: list[str], rows: list[list], widths: list[int], note: str = ""):
    ws = wb.create_sheet(title)
    ws.append(header)
    for c in ws[1]:
        c.font, c.fill = HEAD, HEAD_FILL
    for row in rows:
        ws.append(row)
    for i, w in enumerate(widths):
        ws.column_dimensions[chr(65 + i)].width = w
    ws.freeze_panes = "A2"
    if note:
        ws.cell(row=1, column=len(header) + 2, value=note).font = NOTE
    return ws


def workbook(ex: dict | None, cache: dict) -> Workbook:
    wb = Workbook()
    wb.remove(wb.active)
    ws = wb.create_sheet("Mission")
    ws.append(["Field", "Value"])
    for c in ws[1]:
        c.font, c.fill = HEAD, HEAD_FILL
    ws.append(["Mission name", ex["mission"] if ex else ""])
    ws.append(["Description", ex["description"] if ex else ""])
    ws.column_dimensions["A"].width, ws.column_dimensions["B"].width = 16, 70
    ws.append([])
    for line in [
        "How to fill this workbook (sheet and column names must stay as they are):",
        "• Depot: one row — where the trucks (and their drones) start and end.",
        "• Customers: one row per delivery.",
        "• Fleet: one row per truck — Type is gas or electric; Drones is how many drones it carries (0 = truck only).",
        "• Stations (optional): charging stations for electric trucks.",
        "• Hazards (optional): areas drones must not fly over — centre and Radius in metres.",
        "• Every location needs Latitude and Longitude, or just an Address (it is looked up on the map).",
        "Load it with Load Plan → Open file…, then Edit Plan → Generate Route.",
    ]:
        ws.append([line])
        ws.cell(row=ws.max_row, column=1).font = NOTE

    site_header = ["Name", "Latitude", "Longitude", "Address"]
    widths = [38, 12, 12, 60]
    if ex:
        city = ex["city"]
        dname, daddr = ex["depot"]
        depot = [[dname, *geocode(dname, city, daddr, cache), daddr]]
        customers = [[n, *geocode(n, city, a, cache), a] for n, a in ex["customers"]]
        hazards = [[f"{n} (no-fly)", *geocode(n, city, a, cache), r] for n, a, r in ex["hazards"]]
        fleet = [list(t) for t in ex["fleet"]]
    else:
        depot = []
        customers = []
        hazards = []
        fleet = [["Truck 1", "gas", 2]]
    sheet(wb, "Depot", site_header, depot, widths)
    sheet(wb, "Customers", site_header, customers, widths)
    fl = sheet(wb, "Fleet", ["Truck", "Type", "Drones"], fleet, [14, 12, 10], "Type: gas or electric")
    dv = DataValidation(type="list", formula1='"gas,electric"', allow_blank=False)
    fl.add_data_validation(dv)
    dv.add("B2:B50")
    sheet(wb, "Stations", site_header, [], widths, "Optional: charging stations")
    sheet(wb, "Hazards", ["Name", "Latitude", "Longitude", "Radius (m)"], hazards, [38, 12, 12, 12],
          "Optional: no-fly areas for drones")
    for ws in wb.worksheets:
        for row in ws.iter_rows(min_row=2):
            for c in row:
                c.alignment = Alignment(vertical="top")
    return wb


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    cache = json.loads(CACHE.read_text()) if CACHE.exists() else {}
    workbook(None, cache).save(OUT / "RoutePearl_plan_template.xlsx")
    for ex in EXAMPLES:
        workbook(ex, cache).save(OUT / ex["file"])
        print("wrote", ex["file"])
    print("wrote RoutePearl_plan_template.xlsx")
    return 0


if __name__ == "__main__":
    sys.exit(main())
