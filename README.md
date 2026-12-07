# APV tree placement visualization

These pages show where people placed trees in the APV planting sessions and how those placements cluster.
The data covers 18 sessions at two sites, Mannheim on 2026-09-08 and Kaiserslautern on 2026-09-09, taken from the session logs.
The logs themselves are not part of this repository, `data/data.js` holds everything the pages need from them.

## Running the pages

The pages are published with GitHub Pages at <https://USER.github.io/REPOSITORY/>, which serves the files of this repository as they are, without a build step.
`.nojekyll` keeps GitHub Pages from processing the files with Jekyll.
Pages is set to deploy from the main branch and the repository root.

For local development, the pages load their data with `fetch`, so they have to be served over HTTP and cannot be opened as plain files.
Run the server from the repository root.

```
python3 -m http.server 8000
```

Then open http://localhost:8000/index.html for the 2D comparison or http://localhost:8000/3d.html for the 3D view.
Leaflet, Three.js and the map tiles come from public servers, so the browser needs an internet connection.

## Layout

Both pages share the same layout.
The bar at the top holds the site, the view and the session, and the sidebar on the left holds everything else in sections for the method, the display, the exclusion zones, the final trees, the basemap and, in 2D, the legend.
The sections can be collapsed, and the browser remembers which ones are open.
Controls that do not apply to the current view stay in place and are greyed out, with a tooltip that explains why.
Short messages, such as a refused final tree or a suggested spot, appear for a few seconds at the bottom of the page.
The arrow keys step through the sessions and Esc stops placing final trees.

## The 2D comparison

`index.html` shows the trees on a Leaflet map, in one or more panels next to each other.
The view can show all sessions combined, one session at a time, or every session side by side.
Trees can be drawn as points with cluster hulls, as canopy circles with the 3.25 m radius from the GeoJSON files, as a density heatmap, or colored by how many other sessions placed a tree close by.
The density heatmap is drawn in shades of grey with the cluster outlines, without the single trees.
Each panel runs one clustering method, and the method buttons in the sidebar turn the panels on and off.

## The 3D view

`3d.html` shows one site at a time, either as a density landscape whose hills rise where many trees were placed, or as a scene with trees and the surrounding buildings.
The session select shows all sessions together or one session, and the arrows step through them.
Trees are colored by cluster or by session, and a click on a tree, building, cluster shape or temperature bar shows its details in a panel that the × button or Esc closes.
The density landscape is drawn in shades of grey, so that its colors cannot be mistaken for temperatures.
In the density landscape, the planted trees lie on the ground below the hills as coins, shaded green by session, and a checkbox hides them.

The temperature bars stand for temperature data that is not available yet, so their values are mock data.
Each bar is 15 × 15 cm wide and 1 m high and stands in the middle of a 1 × 1 m grid cell, colored from blue for 25 °C to red for 33 °C.
The mock temperature varies smoothly across the site and drops by up to 4 °C towards the trunk of a final tree.
A switch shows the bars inside the planting areas only, which is the default, everywhere, or not at all.
Buildings get their height from OpenStreetMap where it is mapped, from the number of levels where that is mapped, and are assumed to be 10 m tall otherwise.

## Clustering methods

The pages offer six methods, chosen for sites with only 40 to 50 planted trees, where most sessions placed 6 trees.
Each of them either answers where several sessions placed trees close together, or tests whether that is more than random placement would give.

Session-aware DBSCAN groups trees within a radius, and a tree only seeds a cluster when its neighborhood spans several sessions.
Its chart shows the radius each tree needs to seed a cluster, which helps to choose the radius.
HDBSCAN works without a fixed radius, which checks that the clusters do not just come from the chosen radius.
Mean shift finds the peaks of the smoothed tree density, which are the hilltops of the density heatmap and the 3D landscape when both use the same bandwidth.
Agglomerative clustering merges the closest groups step by step and shows the dendrogram.
It uses complete linkage by default, so the cut height limits the diameter of every cluster.
The Kulldorff spatial scan tests whether single circular hotspots hold significantly more trees than random placement would.
The comparison with random placement tests the whole site, for clustering with Ripley's L and for agreement between sessions.

Methods that force every tree into a group, need the number of clusters in advance, or only repeat another method on this little data were left out.
These were DBSCAN, ST-DBSCAN, OPTICS, DENCLUE, density peaks clustering, Gaussian mixtures, k-medoids, k-means, affinity propagation, spectral clustering, Louvain communities and Getis-Ord Gi*.

## Exclusion zones

Both pages can show exclusion zones, the areas where trees should not be planted.
A zone covers everything within the zone radius of a building, a tree mapped in OpenStreetMap, a fountain, or a statue or monument.
The radius can be set between 1 and 6 m and starts at 2 m.
Zones are drawn with a red outline and a transparent red fill, and a checkbox turns them off.

While zones are shown, planted trees inside a zone are red.
With one session shown, all other trees are green, and with several sessions shown, they keep their session color.

The objects the zones are built from are stored in `data/exclusion-zones.geojson`, one feature per line, with longitude and latitude coordinates.
Each feature has the properties `site`, `kind` and `name`, and buildings also have `height` and `levels`.
Features taken from OpenStreetMap also have an `osm` property with the element they come from, such as `"way/127319590"`.
The file can be edited by hand, for example in QGIS or on geojson.io.
A feature without a `site` property belongs to the site within 150 m of it, and a feature with a new `kind`, such as `"stage"`, becomes an exclusion zone as well.
Features added by hand have no `osm` property, and rebuilding the file keeps them.
Changes to features that have an `osm` property are replaced on the next rebuild, so such changes belong in OpenStreetMap itself.

### Updating the exclusion zone data

`scripts/build_zones.py` asks the Overpass API of OpenStreetMap for everything within 150 m of each site and writes `data/exclusion-zones.geojson`.
It needs Python 3.9 or newer and only uses the standard library.
When Python cannot verify the certificates of the servers, as with the python.org installer on macOS before its Install Certificates command was run, the script downloads with `curl` instead, which uses the certificates of the system.
It reads the planted trees of each site from `data/data.js` to find the area to ask for.

```
python3 scripts/build_zones.py
```

The published pages read `data/exclusion-zones.geojson` from the repository, so a rebuilt file has to be committed and pushed before the site shows the new zones.

The public Overpass servers are slow and often busy, so the script tries three of them in turn for each site and waits up to 3 minutes for each.
The script can be run again at any time, and each run replaces the OpenStreetMap features of the sites it updated and keeps everything else.
When a site gets no answer, the script still writes the sites that did, keeps the older data of the failed site, exits with code 1 and prints the command to retry only that site.
When no site gets an answer, the file is left as it was.
With `--site <id>`, for example `--site kaiserslautern`, it only updates that site and keeps the others, and `--site` can be given more than once.
With `--out <file>` it writes the result somewhere else.

Statues include sculptures, monuments and memorials, but not Stolpersteine, plaques, murals or graffiti, since those are flat and do not block planting.
Tree rows mapped as lines are turned into single trees every 6 m.

## Final trees

Both pages can place final trees, the trees that will really be planted.
"Place final tree" switches the placing mode on, which outlines the maps and shows a hint on them, then a click on the map places a final tree anywhere, inside or outside a cluster, and Esc switches the mode off.
A click on a cluster row in a table shows a suggested spot for that cluster, the cluster tree closest to its center that is outside all exclusion zones, and a click on the suggested spot places the final tree there.
Final trees can be dragged to move them, and their popup in the 2D view or their details in the 3D view have a button to remove them.

A final tree cannot be placed inside an exclusion zone, the click or the drag is refused and the reason appears as a message at the bottom of the page.
This check uses the zone radius of the page and also applies while the zones are hidden.
When the exclusion zones could not be loaded, final trees can still be placed, with a note that the zones were not checked.

Every final tree has a planting area, a circle with the radius set by the "Area of effect" slider next to the button, 5 m to start with.
The planting area is drawn as a filled surface, overlapping planting areas merge into one surface of the same color, and separate ones stay separate.
A planting area is cut where it reaches into an exclusion zone, since only the trunk of a final tree has to stay outside the zones.
This cut uses the zone radius of the page and also applies while the zones are hidden.
The planted trees inside a planting area count as removed, they are drawn faded and their tooltip names the final tree that removed them.
A planted tree inside several areas counts once, for the nearest final tree, a planted tree inside an exclusion zone is never removed, and final trees never remove each other.
The clusters and the density are not recalculated, the density heatmap and the 3D density landscape only get the planting areas cut out.
In the 3D density landscape, a wall closes each cut, and the cluster outlines end at the wall.

Final trees belong to the site, not to a clustering method or a session.
They are kept in the browser's local storage, together with the radius, and both pages show the same final trees, also while both are open.

## Basemaps

Both pages offer OpenStreetMap tiles, CARTO light tiles and a plain background.
CARTO tiles need an API key, which is entered in the CARTO key field and kept only in the browser's local storage.

## Files

| File | Content |
|---|---|
| `index.html`, `js/app.js` | the 2D comparison |
| `js/charts.js` | the charts below the 2D panels |
| `3d.html`, `js/scene3d.js` | the 3D view |
| `js/shared.js` | colors, legend keys and controls used by both pages |
| `js/sites.js` | the sites with their sessions, trees and tree density |
| `js/methods.js` | the clustering method settings and their cached results |
| `js/zones.js` | loading and computing the exclusion zones |
| `js/plan.js` | the final trees, their area of effect and the removed trees |
| `js/algorithms.js` | the clustering methods |
| `js/spatialstats.js` | the hotspot, scan and random placement statistics |
| `js/geometry.js` | hulls, polygons and grids |
| `css/viz.css` | styles for both pages |
| `data/data.js` | the sessions and planted trees of both sites |
| `data/exclusion-zones.geojson` | the objects the exclusion zones are built from |
| `scripts/build_zones.py` | builds `data/exclusion-zones.geojson` from OpenStreetMap |
| `.nojekyll` | keeps GitHub Pages from processing the files with Jekyll |

## Attribution

Map tiles, buildings, mapped trees, fountains and statues come from OpenStreetMap, © OpenStreetMap contributors, available under the Open Database License.
CARTO tiles are © CARTO.
