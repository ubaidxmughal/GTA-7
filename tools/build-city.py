#!/usr/bin/env python3
"""[city] Build the free-roam map of Lahore DHA Phases 6, 7 and 8 for city.html.

    pip install osmium shapely
    python3 tools/build-city.py <pakistan-latest.osm.pbf> <microsoft-buildings-tile.csv.gz> [out.json]

Inputs (both free, open data):
  * OpenStreetMap extract for Pakistan (Geofabrik: https://download.geofabrik.de/asia/pakistan-latest.osm.pbf), ODbL:
    the DHA Phase 6 / 7 / 8 boundaries, every road and street, parks, water, sports grounds, parking, named places,
    and the buildings people have mapped (with levels / heights where tagged).
  * Microsoft Global ML Building Footprints (https://github.com/microsoft/GlobalMLBuildingFootprints), ODbL: building
    outlines traced from satellite imagery. Lahore DHA is in quadkey 123121001 (see its dataset-links.csv).

Output (default public/assets/city/dha.json): a local metric frame centred on the three phases, x = metres east,
z = metres SOUTH (the game's -z is north), coordinates in decimetres (integers):
  { origin: {lat, lon}, bounds, phases: [{name, p}], roads: [{c, w, n?, p}], buildings: [{p, h, t}],
    areas: [{k, p}], pois: [{n, k, x, z}], attribution }
Heights: OSM height / building:levels when tagged, otherwise estimated (DHA houses are two storeys; commercial,
school, hospital and apartment blocks taller; tiny footprints are guard rooms / servant quarters).
"""
import sys, json, math, gzip, re
import osmium
from shapely import wkb as wkblib, wkt as wktlib
from shapely.geometry import shape, LineString, Polygon, Point
from shapely.ops import unary_union
from shapely.prepared import prep
from shapely.strtree import STRtree

PBF, MS = sys.argv[1], sys.argv[2]
OUT = sys.argv[3] if len(sys.argv) > 3 else 'public/assets/city/dha.json'
PHASES = {'DHA phase 6, Lahore': 'Phase 6', 'DHA Phase VI': 'Phase 6', 'DHA Phase 7': 'Phase 7', 'DHA Phase 8': 'Phase 8', 'DHA Ph 8 Sec Z': 'Phase 8 Sector Z'}
MARGIN = 0.0035  # ~350 m of the surrounding roads around the phases
fab = osmium.geom.WKBFactory()

# road class -> (code, width m): DHA boulevards are dual carriageways, sector roads ~12 m, streets 8-10 m
ROADS = {
    'motorway': (0, 24), 'trunk': (1, 22), 'primary': (1, 20), 'secondary': (2, 16), 'tertiary': (3, 12),
    'motorway_link': (4, 8), 'trunk_link': (4, 8), 'primary_link': (4, 8), 'secondary_link': (4, 7.5), 'tertiary_link': (4, 7),
    'unclassified': (5, 9), 'residential': (5, 8.5), 'living_street': (6, 6.5), 'service': (7, 5), 'construction': (5, 8),
    'track': (8, 4), 'footway': (9, 2.5), 'path': (9, 2), 'pedestrian': (9, 4),
}
AREA_KINDS = [  # (tag, values, kind)
    ('leisure', {'park', 'garden', 'golf_course', 'playground', 'common'}, 'park'),
    ('landuse', {'grass', 'recreation_ground', 'village_green'}, 'park'),
    ('natural', {'grassland', 'scrub', 'heath'}, 'scrub'),
    ('natural', {'wood'}, 'wood'), ('landuse', {'forest'}, 'wood'),
    ('natural', {'water', 'wetland'}, 'water'), ('water', {'lake', 'pond', 'reservoir'}, 'water'), ('landuse', {'reservoir', 'basin'}, 'water'),
    ('leisure', {'pitch', 'sports_centre', 'stadium', 'track'}, 'pitch'),
    ('amenity', {'parking'}, 'parking'),
    ('landuse', {'commercial', 'retail'}, 'commercial'),
    ('amenity', {'grave_yard'}, 'graveyard'), ('landuse', {'cemetery'}, 'graveyard'),
    ('landuse', {'farmland', 'meadow'}, 'farm'),
]
POI_KEYS = ('amenity', 'shop', 'leisure', 'tourism', 'place_of_worship', 'office')


class Pass1(osmium.SimpleHandler):
    """phase boundaries"""
    def __init__(s): super().__init__(); s.ph = []
    def area(s, a):
        n = a.tags.get('name')
        if n in PHASES and (a.tags.get('landuse') == 'residential' or a.tags.get('place')):
            try: g = wkblib.loads(fab.create_multipolygon(a), hex=True)
            except Exception: return
            c = g.centroid
            if 31.3 < c.y < 31.65 and 74.2 < c.x < 74.65:  # Lahore only (Karachi has DHA phases with the same names)
                s.ph.append((PHASES[n], g))


ph = Pass1(); ph.apply_file(PBF, locations=True)
by_name = {}
for n, g in ph.ph: by_name[n] = unary_union([by_name[n], g]) if n in by_name else g
dha = unary_union(list(by_name.values()))
zone = dha.buffer(MARGIN)
Z = prep(zone)
lat0, lon0 = dha.centroid.y, dha.centroid.x
KX, KZ = math.cos(math.radians(lat0)) * 111320.0, 110540.0
xz = lambda lon, lat: (int(round((lon - lon0) * KX * 10)), int(round(-(lat - lat0) * KZ * 10)))
flat = lambda coords: [v for c in coords for v in xz(*c)]
print(f'DHA 6/7/8: {round(dha.area * KX * KZ / 1e6, 1)} km2, origin {lat0:.5f}, {lon0:.5f}')


class Pass2(osmium.SimpleHandler):
    def __init__(s):
        super().__init__(); s.roads = []; s.areas = []; s.obld = []; s.pois = []; s.rbs = []; s.signals = []
    def way(s, w):
        t = w.tags
        hw = t.get('highway')
        if hw not in ROADS: return
        try: pts = [(n.lon, n.lat) for n in w.nodes]
        except Exception: return
        if len(pts) < 2: return
        if t.get('junction') in ('roundabout', 'circular') and Z.contains(Point(pts[0])):
            s.rbs.append(flat(pts))  # the ring (closed or a piece of one); the island is built from it
        ln = LineString(pts)
        if not Z.intersects(ln): return
        ln = ln.intersection(zone)
        c, wdt = ROADS[hw]
        lanes = t.get('lanes')
        if lanes and lanes.isdigit() and c in (1, 2, 3, 5): wdt = max(wdt, int(lanes) * 3.4 + (0 if t.get('oneway') == 'yes' else 1))
        if t.get('oneway') == 'yes' and c in (1, 2): wdt = max(7.5, wdt / 2)  # one carriageway of a mapped dual road
        for part in getattr(ln, 'geoms', [ln]):
            if part.length * KX < 3: continue
            r = {'c': c, 'w': round(wdt, 1), 'p': flat(part.simplify(0.000004).coords)}
            if t.get('name'): r['n'] = t.get('name')
            if t.get('oneway') == 'yes': r['o'] = 1
            if t.get('bridge') == 'yes' or t.get('layer', '0') not in ('0', ''): r['l'] = 1
            s.roads.append(r)
    def area(s, a):
        t = a.tags
        try: g = wkblib.loads(fab.create_multipolygon(a), hex=True)
        except Exception: return
        if not Z.intersects(g): return
        if 'building' in t:
            if not Z.contains(g.centroid): return
            h = None
            try: h = float(re.sub(r'[^0-9.]', '', t.get('height', '')) or 'x')
            except ValueError: pass
            if h is None and t.get('building:levels', '').replace('.', '').isdigit(): h = float(t['building:levels']) * 3.3 + 0.8
            s.obld.append((g, h, t.get('building'), t.get('name')))
            return
        for key, vals, kind in AREA_KINDS:
            if t.get(key) in vals:
                g2 = g.intersection(zone)
                for poly in getattr(g2, 'geoms', [g2]):
                    if poly.geom_type == 'Polygon' and poly.area * KX * KZ > 30:
                        s.areas.append({'k': kind, 'p': flat(poly.simplify(0.000006).exterior.coords[:-1])})
                break
        n = t.get('name')
        if n and any(k in t for k in POI_KEYS) and Z.contains(g.centroid):
            k = t.get('amenity') or t.get('shop') or t.get('leisure') or t.get('tourism') or 'place'
            s.pois.append({'n': n, 'k': k, 'x': xz(g.centroid.x, g.centroid.y)[0], 'z': xz(g.centroid.x, g.centroid.y)[1]})
    def node(s, n):
        t = n.tags
        if t.get('highway') == 'traffic_signals':
            p = Point(n.location.lon, n.location.lat)
            if Z.contains(p): s.signals.append(list(xz(p.x, p.y)))
        if not t.get('name') or not any(k in t for k in POI_KEYS): return
        p = Point(n.location.lon, n.location.lat)
        if not Z.contains(p): return
        k = t.get('amenity') or t.get('shop') or t.get('leisure') or t.get('tourism') or 'place'
        if t.get('cuisine') and k == 'place': k = 'restaurant'
        x, z = xz(p.x, p.y)
        s.pois.append({'n': t['name'], 'k': k, 'x': x, 'z': z})


p2 = Pass2(); p2.apply_file(PBF, locations=True)
print(f'OSM: {len(p2.roads)} road pieces, {len(p2.areas)} areas, {len(p2.obld)} mapped buildings, {len(p2.pois)} named places, {len(p2.rbs)} roundabout ways, {len(p2.signals)} signals')

# commercial zones (for taller blocks): mapped commercial land + the plaza frontage of DHA's commercial streets
# (Broadway Commercial in Phase 8 is 4-6 storey plazas along Broadway; OSM does not map it as commercial land)
from shapely.geometry import MultiLineString
COMMERCIAL_STREETS = {'Broadway'}
ph8 = by_name.get('Phase 8')
fronts = []
for r in p2.roads:
    if r.get('n') in COMMERCIAL_STREETS:
        ln = LineString([(r['p'][i] / 10, r['p'][i + 1] / 10) for i in range(0, len(r['p']), 2)])
        fronts.append(ln.buffer(45))
ph8_local = Polygon([(xz(x, y)[0] / 10, xz(x, y)[1] / 10) for x, y in max(getattr(ph8, 'geoms', [ph8]), key=lambda q: q.area).exterior.coords]) if ph8 else None
front = unary_union(fronts).intersection(ph8_local) if fronts and ph8_local is not None else Polygon()
comm = unary_union([Polygon([(a['p'][i] / 10, a['p'][i + 1] / 10) for i in range(0, len(a['p']), 2)]) for a in p2.areas if a['k'] == 'commercial'] + [front])
CP = prep(comm.buffer(15)) if not comm.is_empty else None

def height(area_m2, typ, x, z, seed):
    r = ((seed * 2654435761) % 1000) / 1000
    if area_m2 < 35: return 3.3
    if typ in ('commercial', 'retail', 'office', 'apartments', 'hotel'): return 13 + r * 10
    if typ in ('school', 'college', 'university', 'hospital'): return 10 + r * 4
    if typ in ('mosque',): return 9
    if CP and CP.contains(Point(x, z)): return 13 + r * 9 if area_m2 > 150 else 10 + r * 4  # commercial area plazas
    if area_m2 > 900: return 9 + r * 5  # big blocks: schools, clubs, warehouses
    return 7.0 + r * 1.4  # DHA house: ground + first floor + parapet

TYPE = {'house': 0, 'residential': 0, 'yes': 0, 'detached': 0, 'commercial': 1, 'retail': 1, 'office': 1, 'apartments': 2, 'hotel': 2,
        'school': 3, 'college': 3, 'university': 3, 'hospital': 4, 'mosque': 5, 'industrial': 6, 'warehouse': 6}
blds = []
osm_polys = []
for g, h, typ, name in p2.obld:
    poly = max(getattr(g, 'geoms', [g]), key=lambda q: q.area)
    loc = Polygon([(c[0] - lon0, c[1] - lat0) for c in poly.exterior.coords])
    osm_polys.append(poly)
    a = poly.area * KX * KZ
    x, z = (v / 10 for v in xz(poly.centroid.x, poly.centroid.y))
    hh = h if h else height(a, typ, x, z, len(blds) + 7)
    b = {'p': flat(poly.simplify(0.000003).exterior.coords[:-1]), 'h': round(hh, 1), 't': TYPE.get(typ, 0)}
    if name: b['n'] = name
    blds.append(b)
tree = STRtree(osm_polys) if osm_polys else None
ms_n = ms_dup = 0
for line in gzip.open(MS, 'rt'):
    f = json.loads(line)
    g = shape(f['geometry'])
    c = g.centroid
    if not Z.contains(c): continue
    ms_n += 1
    if tree is not None and any(osm_polys[i].intersects(c) for i in tree.query(c)): ms_dup += 1; continue  # OSM already has it
    poly = max(getattr(g, 'geoms', [g]), key=lambda q: q.area)
    a = poly.area * KX * KZ
    if a < 12: continue
    x, z = (v / 10 for v in xz(c.x, c.y))
    inC = CP is not None and CP.contains(Point(x, z))
    blds.append({'p': flat(poly.simplify(0.000003).exterior.coords[:-1]), 'h': round(height(a, 'commercial' if inC and a > 120 else 'yes', x, z, ms_n), 1), 't': 1 if inC and a > 120 else 0})
print(f'Microsoft footprints: {ms_n} in the area, {ms_dup} already mapped in OSM -> {len(blds)} buildings in all')

phases = [{'name': n, 'p': flat(max(getattr(g, 'geoms', [g]), key=lambda q: q.area).simplify(0.00001).exterior.coords[:-1])} for n, g in by_name.items()]
seen = set(); pois = []
for p in p2.pois:
    key = (p['n'], p['x'] // 200, p['z'] // 200)
    if key in seen: continue
    seen.add(key); pois.append(p)
# places OpenStreetMap does not have yet (offices, new restaurants...): public/assets/city/places.json
import os
EXTRA = os.path.join(os.path.dirname(OUT), 'places.json')
if os.path.exists(EXTRA):
    for e in json.load(open(EXTRA)):
        x, z = xz(e['lon'], e['lat'])
        pois.append({'n': e['name'], 'k': e.get('kind', 'office'), 'x': x, 'z': z, **({'a': 1} if e.get('approximate') else {})})
    print(f'+ {len(json.load(open(EXTRA)))} places from {EXTRA}')
minx, minz, maxx, maxz = zone.bounds
b0, b1 = xz(minx, maxz), xz(maxx, miny := minz)
out = {
    'origin': {'lat': round(lat0, 6), 'lon': round(lon0, 6)}, 'unit': 0.1,
    'bounds': [b0[0], b0[1], b1[0], b1[1]],
    'phases': phases, 'roads': p2.roads, 'buildings': blds, 'areas': p2.areas, 'pois': pois,
    'roundabouts': p2.rbs, 'signals': p2.signals,
    'attribution': 'Map data (c) OpenStreetMap contributors, ODbL 1.0. Building footprints (c) Microsoft (Global ML Building Footprints), ODbL 1.0.',
}
import os
os.makedirs(os.path.dirname(OUT), exist_ok=True)
json.dump(out, open(OUT, 'w'), separators=(',', ':'))
print(f'wrote {OUT}: {os.path.getsize(OUT) / 1e6:.1f} MB')
