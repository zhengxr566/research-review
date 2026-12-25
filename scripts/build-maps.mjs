/**
 * Makes the base maps of the map networks (src/maps/*.json): region outlines already projected to a flat
 * drawing, so the app needs no map library. Only run again to change the maps; the results are committed.
 *
 * Source: Natural Earth 5.1.2 (public domain), https://github.com/nvkelso/natural-earth-vector, folder geojson:
 *   ne_50m_admin_0_countries.geojson, ne_10m_admin_1_states_provinces.geojson
 * Usage:  npm i --no-save d3-geo d3-geo-projection topojson-server topojson-client topojson-simplify
 *         node scripts/build-maps.mjs <folder with the two files>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { geoConicEqualArea, geoPath } from 'd3-geo';
import { geoProject, geoRobinson } from 'd3-geo-projection';
import { topology } from 'topojson-server';
import { feature, merge } from 'topojson-client';
import { presimplify, simplify } from 'topojson-simplify';

const src = process.argv[2];
const load = (f) => JSON.parse(readFileSync(`${src}/${f}.geojson`, 'utf8')).features;
const r1 = (n) => Math.round(n * 10) / 10;

/** groups: Map id → { names, label: [lon, lat], features[] } */
function build(name, groups, projection, width, minArea) {
  const all = { type: 'FeatureCollection', features: [...groups].flatMap(([id, g]) => g.features.map((f) => ({ type: 'Feature', id, properties: {}, geometry: f.geometry }))) };
  projection.fitWidth(width, all);
  const flat = geoProject(all, projection);
  const height = Math.ceil(geoPath().bounds(flat)[1][1]);
  let topo = presimplify(topology({ m: flat }, 1e5));
  topo = simplify(topo, minArea);
  const path = geoPath().digits(1);
  const regions = [...groups].map(([id, g]) => {
    const geoms = topo.objects.m.geometries.filter((x) => x.id === id);
    const shape = geoms.length > 1 ? merge(topo, geoms) : feature(topo, geoms[0]).geometry;
    const [[x0, y0], [x1, y1]] = path.bounds(shape);
    const [cx, cy] = projection(g.label);
    // the size of its largest piece decides whether the region needs a dot to be seen and hit
    const parts = shape.type === 'Polygon' ? [shape.coordinates] : shape.coordinates;
    const size = Math.max(...parts.map((c) => { const [[a, b], [c2, d]] = path.bounds({ type: 'Polygon', coordinates: c }); return Math.min(c2 - a, d - b); }));
    const main = parts.map((c) => path.bounds({ type: 'Polygon', coordinates: c })).sort((a, b) => (b[1][0] - b[0][0]) * (b[1][1] - b[0][1]) - (a[1][0] - a[0][0]) * (a[1][1] - a[0][1]))[0];
    const d = path(shape);
    if (!d || ![x0, y0, x1, y1, cx, cy].every(Number.isFinite)) throw new Error('bad shape: ' + id);
    return { id, ...g.names, x: r1(cx), y: r1(cy), w: r1(main[1][0] - main[0][0]), s: r1(size), d };
  });
  const json = JSON.stringify({ width, height, regions });
  writeFileSync(new URL(`../src/maps/${name}.json`, import.meta.url), json);
  console.log(name, regions.length, 'regions', width + '×' + height, (json.length / 1024).toFixed(0) + ' KB');
}

// ---- the world by country ----
// everyday short names where Natural Earth has the long official one: [Chinese, Japanese]
const SHORT = {
  CHN: ['中国', '中国'], TWN: ['台湾', '台湾'], KOR: ['韩国', '韓国'], PRK: ['朝鲜', '北朝鮮'], CYN: ['北塞浦路斯', '北キプロス'], DOM: ['多米尼加共和国', 'ドミニカ共和国'],
  COD: ['刚果（金）', 'コンゴ民主共和国'], COG: ['刚果（布）', 'コンゴ共和国'], USA: ['美国', 'アメリカ'], ARE: ['阿联酋', 'アラブ首長国連邦'], MNG: ['蒙古', 'モンゴル'],
  ZAF: ['南非', '南アフリカ'], THA: ['泰国', 'タイ'], MLI: ['马里', 'マリ'], KOS: ['科索沃', 'コソボ'], CAF: ['中非', '中央アフリカ'], BIH: ['波黑', 'ボスニア・ヘルツェゴビナ'], IOA: ['澳属印度洋领地', 'オーストラリア領インド洋地域'],
};
const world = new Map();
for (const f of load('ne_50m_admin_0_countries')) {
  const p = f.properties;
  if (p.ADM0_A3 === 'ATA') continue; // Antarctica would take a quarter of the drawing
  const [zh, ja] = SHORT[p.ADM0_A3] ?? [p.NAME_ZH, p.NAME_JA];
  world.set(p.ADM0_A3, { names: { zh, ja, en: p.NAME_LONG }, label: [p.LABEL_X, p.LABEL_Y], features: [f] });
}
build('world', world, geoRobinson().rotate([-155, 0]), 2000, 0.25); // the Pacific in the middle, as on Chinese and Japanese maps

// ---- China by province ----
const CN = { 'CN-XJ': ['新疆', '新疆ウイグル'], 'CN-XZ': ['西藏', 'チベット'], 'CN-NM': ['内蒙古', '内モンゴル'], 'CN-GX': ['广西', '広西チワン族'], 'CN-NX': ['宁夏', '寧夏回族'] };
const WHOLE = { TWN: ['CN-TW', '台湾', '台湾', 'Taiwan', [120.95, 23.75]], HKG: ['CN-HK', '香港', '香港', 'Hong Kong', [114.15, 22.37]], MAC: ['CN-MO', '澳门', 'マカオ', 'Macau', [113.55, 22.16]] };
const china = new Map();
for (const f of load('ne_10m_admin_1_states_provinces')) {
  const p = f.properties;
  const whole = WHOLE[p.adm0_a3];
  if (p.adm0_a3 !== 'CHN' && !whole) continue;
  const id = whole ? whole[0] : p.iso_3166_2 === 'CN-X01~' ? 'CN-HI' : p.iso_3166_2; // the Paracel Islands go with Hainan
  const g = china.get(id) ?? { features: [] };
  g.features.push(f);
  if (whole) (g.names = { zh: whole[1], ja: whole[2], en: whole[3] }, g.label = whole[4]);
  else if (p.iso_3166_2 === id) {
    const [zh, ja] = CN[id] ?? [p.name_zh, p.name_ja];
    (g.names = { zh, ja, en: p.name }, g.label = [p.longitude, p.latitude]);
  }
  china.set(id, g);
}
build('china', china, geoConicEqualArea().parallels([25, 47]).rotate([-105, 0]), 1400, 0.3);
