#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import math
import os
import re
import shutil
import ssl
import subprocess
import sys
import time
from dataclasses import dataclass
from datetime import date
from functools import partial
from pathlib import Path
from typing import Any, Optional
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlparse
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent.parent
DATA_FILE = ROOT / "data" / "data.js"
DEFAULT_OUT = ROOT / "data" / "exclusion-zones.geojson"
SERVERS = (
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
)
USER_AGENT = "apv-viz-zone-builder/1.0"
TIMEOUT_S = 180
EARTH_R = 6371008.8
SITE_PAD_M = 150
DIGITS = 7
TREE_ROW_SPACING_M = 6
TREE_TAGS = ("species", "species:de", "genus", "taxon", "leaf_type", "leaf_cycle", "height", "diameter_crown", "circumference", "denotation", "start_date")
ARTWORK_SKIPPED = {"mural", "graffiti", "painting", "mosaic"}
MEMORIAL_SKIPPED = {"stolperstein", "plaque", "blue_plaque"}
KIND_ORDER = ("building", "tree", "fountain", "statue")
ATTRIBUTION = "© OpenStreetMap contributors, ODbL 1.0, https://www.openstreetmap.org/copyright"
SITE_PATTERN = re.compile(r'\bid:\s*"([^"]+)",\s*name:\s*"([^"]+)"')
TREES_PATTERN = re.compile(r"trees:\s*\[((?:\s*\[[^\]]*\]\s*,?)*)\s*\]")
COORD_PATTERN = re.compile(r"\[\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)")
QUERY = (
    "[out:json][timeout:120];("
    'way["building"]({bbox});relation["building"]({bbox});node["natural"="tree"]({bbox});'
    'way["natural"="tree_row"]({bbox});nwr["amenity"="fountain"]({bbox});'
    'nwr["tourism"="artwork"]({bbox});nwr["historic"~"^(memorial|monument)$"]({bbox});'
    ");out geom;"
)

Feature = dict[str, Any]


class BuildError(Exception):
    pass


@dataclass(frozen=True)
class Site:
    id: str
    name: str
    lat0: float
    lon0: float
    kx: float
    ky: float
    min_x: float
    max_x: float
    min_y: float
    max_y: float

    def to_local(self, lat: float, lon: float) -> tuple[float, float]:
        return (lon - self.lon0) * self.kx, (lat - self.lat0) * self.ky

    def to_lat_lon(self, x: float, y: float) -> tuple[float, float]:
        return self.lat0 + y / self.ky, self.lon0 + x / self.kx

    def bbox(self, pad: float) -> str:
        south, west = self.to_lat_lon(self.min_x - pad, self.min_y - pad)
        north, east = self.to_lat_lon(self.max_x + pad, self.max_y + pad)
        return f"{south},{west},{north},{east}"


def make_site(site_id: str, name: str, coords: list[tuple[float, float]]) -> Site:
    lat0 = sum(lat for lat, _ in coords) / len(coords)
    lon0 = sum(lon for _, lon in coords) / len(coords)
    kx = EARTH_R * math.radians(1) * math.cos(math.radians(lat0))
    ky = EARTH_R * math.radians(1)
    xs = [(lon - lon0) * kx for _, lon in coords]
    ys = [(lat - lat0) * ky for lat, _ in coords]
    return Site(site_id, name, lat0, lon0, kx, ky, min(xs), max(xs), min(ys), max(ys))


def read_sites(path: Path) -> list[Site]:
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as err:
        raise BuildError(f"cannot read {path}: {err}") from err
    matches = list(SITE_PATTERN.finditer(text))
    if not matches:
        raise BuildError(f"no sites found in {path}")
    sites = []
    for i, match in enumerate(matches):
        end = matches[i + 1].start() if i + 1 < len(matches) else len(text)
        block = text[match.end():end]
        coords = [(float(lat), float(lon)) for trees in TREES_PATTERN.findall(block) for lat, lon in COORD_PATTERN.findall(trees)]
        if not coords:
            raise BuildError(f"site {match.group(1)} in {path} has no planted trees")
        sites.append(make_site(match.group(1), match.group(2), coords))
    return sites


def log(message: str) -> None:
    print(message, flush=True)


def post_with_urllib(url: str, body: bytes) -> dict[str, Any]:
    with urlopen(Request(url, data=body, headers={"User-Agent": USER_AGENT}), timeout=TIMEOUT_S) as response:
        return json.load(response)


def post_with_curl(url: str, body: bytes) -> dict[str, Any]:
    curl = shutil.which("curl")
    if not curl:
        raise BuildError("Python cannot verify the server certificate and curl is not installed")
    result = subprocess.run(
        [curl, "--silent", "--show-error", "--fail", "--max-time", str(TIMEOUT_S), "--user-agent", USER_AGENT, "--data-binary", "@-", url],
        input=body,
        capture_output=True,
    )
    if result.returncode != 0:
        raise BuildError(result.stderr.decode(errors="replace").strip() or f"curl exited with code {result.returncode}")
    return json.loads(result.stdout)


def post(url: str, body: bytes) -> dict[str, Any]:
    try:
        return post_with_urllib(url, body)
    except URLError as err:
        if not isinstance(err.reason, ssl.SSLCertVerificationError):
            raise
    log(f"  {urlparse(url).netloc}: Python cannot verify the certificate, asking again with curl")
    return post_with_curl(url, body)


def overpass(query: str) -> dict[str, Any]:
    body = urlencode({"data": query}).encode()
    failures = []
    for url in SERVERS:
        host = urlparse(url).netloc
        started = time.monotonic()
        try:
            answer = post(url, body)
            remark = answer.get("remark", "")
            if re.search("error", remark, re.IGNORECASE):
                raise BuildError(remark)
        except HTTPError as err:
            reason = f"HTTP {err.code}"
        except (URLError, OSError, ValueError, BuildError) as err:
            reason = str(getattr(err, "reason", err))
        else:
            log(f"  {host} answered after {time.monotonic() - started:.0f} s")
            return answer
        log(f"  {host} failed after {time.monotonic() - started:.0f} s with {reason}")
        failures.append(f"{host}: {reason}")
    raise BuildError(f"no Overpass server answered ({', '.join(failures)})")


def fetch_site(site: Site) -> list[Feature]:
    log(f"{site.name}: asking Overpass, this usually takes 30 to 60 s")
    return features_of(site, overpass(QUERY.format(bbox=site.bbox(SITE_PAD_M))))


def along_line(line: list[tuple[float, float]], step: float) -> list[tuple[float, float]]:
    points = []
    offset = 0.0
    for (ax, ay), (bx, by) in zip(line, line[1:]):
        length = math.hypot(bx - ax, by - ay)
        if not length:
            continue
        d = offset
        while d <= length:
            points.append((ax + (bx - ax) * d / length, ay + (by - ay) * d / length))
            d += step
        offset = d - length
    return points


def coord(point: dict[str, float]) -> list[float]:
    return [round(point["lon"], DIGITS), round(point["lat"], DIGITS)]


def is_closed(ring: list[dict[str, float]]) -> bool:
    return len(ring) >= 4 and ring[0]["lat"] == ring[-1]["lat"] and ring[0]["lon"] == ring[-1]["lon"]


def outlines(element: dict[str, Any]) -> list[list[dict[str, float]]]:
    if element["type"] == "way":
        rings = [element.get("geometry") or []]
    else:
        rings = [m["geometry"] for m in element.get("members", []) if m.get("type") == "way" and m.get("role") != "inner" and m.get("geometry")]
    return [[p for p in ring if p] for ring in rings]


def shapes(element: dict[str, Any]) -> list[dict[str, Any]]:
    if element["type"] == "node":
        return [{"type": "Point", "coordinates": coord(element)}]
    return [
        {"type": "Polygon", "coordinates": [[coord(p) for p in ring]]} if is_closed(ring) else {"type": "LineString", "coordinates": [coord(p) for p in ring]}
        for ring in outlines(element)
        if len(ring) >= 2
    ]


def is_statue(tags: dict[str, str]) -> bool:
    return (
        (tags.get("tourism") == "artwork" and tags.get("artwork_type") not in ARTWORK_SKIPPED)
        or (tags.get("historic") == "memorial" and tags.get("memorial") not in MEMORIAL_SKIPPED)
        or tags.get("historic") == "monument"
    )


def tree_properties(tags: dict[str, str], row: bool) -> dict[str, Any]:
    picked = {k: tags[k] for k in TREE_TAGS if tags.get(k)}
    return {"kind": "tree", **({"row": True} if row else {}), **({"tags": picked} if picked else {})}


def make_feature(site: Site, source: str, properties: dict[str, Any], geometry: dict[str, Any]) -> Feature:
    return {"type": "Feature", "properties": {"site": site.id, **properties, "osm": source}, "geometry": geometry}


def features_of(site: Site, answer: dict[str, Any]) -> list[Feature]:
    features = []
    for element in answer.get("elements", []):
        tags = element.get("tags") or {}
        feature = partial(make_feature, site, f"{element['type']}/{element['id']}")
        name = {"name": tags["name"]} if tags.get("name") else {}
        if tags.get("building"):
            size = {k: tags[t] for k, t in (("height", "height"), ("levels", "building:levels")) if tags.get(t)}
            for ring in outlines(element):
                if len(ring) >= 3:
                    closed = ring if is_closed(ring) else [*ring, ring[0]]
                    features.append(feature({"kind": "building", **name, **size}, {"type": "Polygon", "coordinates": [[coord(p) for p in closed]]}))
        elif tags.get("amenity") == "fountain":
            features.extend(feature({"kind": "fountain", **name}, shape) for shape in shapes(element))
        elif is_statue(tags):
            features.extend(feature({"kind": "statue", **name}, shape) for shape in shapes(element))
        elif tags.get("natural") == "tree" and element["type"] == "node":
            features.append(feature(tree_properties(tags, False), {"type": "Point", "coordinates": coord(element)}))
        elif tags.get("natural") == "tree_row" and element["type"] == "way":
            line = [site.to_local(p["lat"], p["lon"]) for p in element.get("geometry") or [] if p]
            for x, y in along_line(line, TREE_ROW_SPACING_M):
                lat, lon = site.to_lat_lon(x, y)
                features.append(feature(tree_properties(tags, True), {"type": "Point", "coordinates": coord({"lat": lat, "lon": lon})}))
    return features


def read_existing(path: Path) -> list[Feature]:
    if not path.exists():
        return []
    try:
        return json.loads(path.read_text(encoding="utf-8"))["features"]
    except (OSError, ValueError, KeyError, TypeError) as err:
        raise BuildError(f"cannot read the existing {path}, move it away to build a new one: {err}") from err


def dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def write_geojson(path: Path, features: list[Feature]) -> int:
    header = dumps({"type": "FeatureCollection", "attribution": ATTRIBUTION, "generated": date.today().isoformat()})
    text = f"{header[:-1]},\"features\":[\n" + ",\n".join(dumps(f) for f in features) + "\n]}\n"
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(f"{path.name}.partial")
    temp.write_text(text, encoding="utf-8")
    os.replace(temp, path)
    return len(text.encode("utf-8"))


def properties_of(f: Feature) -> dict[str, Any]:
    return f.get("properties") or {}


def build(args: argparse.Namespace) -> list[Site]:
    sites = read_sites(DATA_FILE)
    unknown = [i for i in args.site or [] if i not in {s.id for s in sites}]
    if unknown:
        raise BuildError(f"unknown site {', '.join(unknown)}, the sites are {', '.join(s.id for s in sites)}")
    selected = [s for s in sites if not args.site or s.id in args.site]
    existing = read_existing(args.out)
    fetched: dict[str, list[Feature]] = {}
    failed = []
    for site in selected:
        try:
            fetched[site.id] = fetch_site(site)
        except BuildError as err:
            log(f"{site.name}: {err}")
            failed.append(site)
    if not fetched:
        raise BuildError(f"no site could be updated, {args.out} was left as it was")
    kept = [f for f in existing if not (properties_of(f).get("osm") and properties_of(f).get("site") in fetched)]
    site_order = {s.id: i for i, s in enumerate(sites)}
    kind_order = {k: i for i, k in enumerate(KIND_ORDER)}

    def order(f: Feature) -> tuple[int, int]:
        properties = properties_of(f)
        return site_order.get(properties.get("site"), len(sites)), kind_order.get(properties.get("kind"), len(KIND_ORDER))

    features = sorted(kept + [f for site_features in fetched.values() for f in site_features], key=order)
    size = write_geojson(args.out, features)
    for site in sites:
        own = [properties_of(f) for f in features if properties_of(f).get("site") == site.id]
        counts = ", ".join(f"{sum(1 for p in own if p.get('kind') == kind)} {kind}" for kind in KIND_ORDER)
        added = sum(1 for p in own if not p.get("osm"))
        kept_state = "kept from the existing file" if own else "no data yet"
        state = "updated" if site.id in fetched else f"not updated, {kept_state}" if site in failed else kept_state
        log(f"{site.name}: {state}, {counts}{f', {added} added by hand' if added else ''}")
    log(f"Wrote {len(features)} features, {size // 1024} KB, to {args.out}")
    return failed


def parse_args(argv: Optional[list[str]]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Fetch the buildings, mapped trees, fountains and statues around the APV sites from OpenStreetMap "
        "and write them as the GeoJSON the exclusion zones are built from. "
        "Features without an osm property were added by hand and are kept."
    )
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT, help=f"file to write, by default {DEFAULT_OUT}")
    parser.add_argument(
        "--site",
        action="append",
        help="update only this site, for example mannheim, and keep the other sites from the existing file, can be given more than once",
    )
    return parser.parse_args(argv)


def main(argv: Optional[list[str]] = None) -> int:
    args = parse_args(argv)
    try:
        failed = build(args)
    except BuildError as err:
        print(f"error: {err}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("stopped, nothing was written", file=sys.stderr)
        return 130
    if failed:
        rerun = " ".join(f"--site {s.id}" for s in failed)
        print(f"error: {', '.join(s.name for s in failed)} could not be updated, run again with {rerun} to retry", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
