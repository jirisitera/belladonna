import { writeFileSync } from "node:fs";

const SOURCE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson";
const DETAILED = ["CZ"];

async function load(scale) {
  const response = await fetch(`${SOURCE}/ne_${scale}_admin_0_countries.geojson`);
  if (!response.ok) {
    throw new Error(`Could not download the map: HTTP ${response.status}`);
  }
  const { features } = await response.json();
  return features.map(({ properties, geometry }) => ({
    code: properties.ISO_A2_EH === "-99" ? null : properties.ISO_A2_EH,
    polygons: geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates,
  }));
}
const [simple, detailed] = await Promise.all([load("110m"), load("50m")]);

const known = new Set(simple.map(({ code }) => code));
const countries = [
  ...simple.filter(({ code }) => !DETAILED.includes(code)),
  ...detailed.filter(({ code }) => code && (!known.has(code) || DETAILED.includes(code))),
];

const isCrimea = ([outline]) => outline.every(([lon, lat]) => lon > 32 && lon < 37 && lat > 44 && lat < 47);
const russia = countries.find(({ code }) => code === "RU");
const ukraine = countries.find(({ code }) => code === "UA");
ukraine.polygons.push(...russia.polygons.filter(isCrimea));
russia.polygons = russia.polygons.filter((polygon) => !isCrimea(polygon));

const round = (value) => Math.round(value * 100) / 100;
const output = countries.map(({ code, polygons }) => ({
  code,
  geometry: {
    type: "MultiPolygon",
    coordinates: polygons.map((rings) => rings.map((ring) => ring.map(([lon, lat]) => [round(lon), round(lat)]))),
  },
}));
const json = JSON.stringify(output) + "\n";
writeFileSync(new URL("../src/assets/countries.json", import.meta.url), json);
console.log(`Saved ${output.length} countries, ${Math.round(json.length / 1024)} kB`);
