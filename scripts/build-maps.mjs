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
import { geoAlbersUsa, geoAzimuthalEqualArea, geoBounds, geoConicEqualArea, geoPath } from 'd3-geo';
import { geoProject, geoRobinson } from 'd3-geo-projection';
import { topology } from 'topojson-server';
import { feature, merge } from 'topojson-client';
import { presimplify, simplify } from 'topojson-simplify';

const src = process.argv[2];
const load = (f) => JSON.parse(readFileSync(`${src}/${f}.geojson`, 'utf8')).features;
const r1 = (n) => Math.round(n * 10) / 10;

/** groups: Map id → { names, label?: [lon, lat], features[] }; the drawing's longer side is at most `width` when `square` */
function build(name, groups, projection, width, minArea, square) {
  const all = { type: 'FeatureCollection', features: [...groups].flatMap(([id, g]) => g.features.map((f) => ({ type: 'Feature', id, properties: {}, geometry: f.geometry }))) };
  if (square) projection.fitSize([width, width], all);
  else projection.fitWidth(width, all);
  let flat = geoProject(all, projection);
  if (square) {
    // fitSize centres the drawing in the square: take off the empty margins
    const [[x, y]] = geoPath().bounds(flat), [tx, ty] = projection.translate();
    projection.translate([tx - x, ty - y]);
    flat = geoProject(all, projection);
  }
  const height = Math.ceil(geoPath().bounds(flat)[1][1]);
  if (square) width = Math.ceil(geoPath().bounds(flat)[1][0]);
  let topo = presimplify(topology({ m: flat }, 1e5));
  topo = simplify(topo, minArea);
  const path = geoPath().digits(1);
  const regions = [...groups].map(([id, g]) => {
    const geoms = topo.objects.m.geometries.filter((x) => x.id === id);
    const shape = geoms.length > 1 ? merge(topo, geoms) : feature(topo, geoms[0]).geometry;
    const [[x0, y0], [x1, y1]] = path.bounds(shape);
    // the size of its largest piece decides whether the region needs a dot to be seen and hit
    const parts = shape.type === 'Polygon' ? [shape.coordinates] : shape.coordinates;
    const size = Math.max(...parts.map((c) => { const [[a, b], [c2, d]] = path.bounds({ type: 'Polygon', coordinates: c }); return Math.min(c2 - a, d - b); }));
    const main = parts.map((c) => path.bounds({ type: 'Polygon', coordinates: c })).sort((a, b) => (b[1][0] - b[0][0]) * (b[1][1] - b[0][1]) - (a[1][0] - a[0][0]) * (a[1][1] - a[0][1]))[0];
    const biggest = parts.map((c) => ({ type: 'Polygon', coordinates: c })).sort((a, b) => path.area(b) - path.area(a))[0];
    const [cx, cy] = (g.label && projection(g.label)) || path.centroid(biggest);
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

// ---- other countries by their first-level divisions ----
const divisions = load('ne_10m_admin_1_states_provinces');
const DROP_NAMES = (p) => !p.name_zh || /~$/.test(p.iso_3166_2);
/** corrections and shorter names: [Chinese, Japanese] (null: as in the data) */
const NAMES = {
  'JP-13': ['东京都', null],
  'KR-11': ['首尔特别市', null], 'KR-26': ['釜山广域市', null], 'KR-27': ['大邱广域市', null], 'KR-28': ['仁川广域市', null], 'KR-50': ['世宗特别自治市', null],
  'US-DC': ['华盛顿特区', null], 'US-NE': ['内布拉斯加州', null], 'US-WV': ['西弗吉尼亚州', 'ウェストバージニア州'],
  'CA-BC': ['不列颠哥伦比亚省', null], 'CA-SK': ['萨斯喀彻温省', null], 'CA-MB': ['曼尼托巴省', null], 'CA-QC': ['魁北克省', null], 'CA-NB': ['新不伦瑞克省', 'ニューブランズウィック州'], 'CA-NL': ['纽芬兰与拉布拉多省', null], 'CA-NS': ['新斯科舍省', null], 'CA-PE': ['爱德华王子岛省', null],
  'AU-ACT': ['首都领地', '首都特別地域'],
  'IN-DH': ['达德拉-纳加尔哈维利和达曼-第乌', 'ダードラー・ナガル・ハヴェーリーおよびダマン・ディーウ'], 'IN-OR': ['奥里萨邦', 'オディシャ州'], 'IN-TG': ['特伦甘纳邦', 'テランガーナ州'],
  'BR-ES': ['圣埃斯皮里图州', null], 'BR-DF': ['联邦区', 'ブラジリア連邦区'],
  'RU-KAM': ['堪察加边疆区', null], 'RU-IRK': ['伊尔库茨克州', null], 'RU-ALT': ['阿尔泰边疆区', 'アルタイ地方'], 'RU-KHM': ['汉特-曼西自治区', 'ハンティ・マンシ自治管区'],
};
for (const p of divisions.map((f) => f.properties)) if (p.adm0_a3 === 'BRA' && !NAMES[p.iso_3166_2] && !p.name_zh.endsWith('州')) NAMES[p.iso_3166_2] = [p.name_zh + '州', null];

// names the data puts on far-off islands
const LABEL_AT = { 'JP-46': [130.6, 31.75], 'RU-SAK': [142.9, 50.3], 'IN-AN': [92.8, 12.3] };

// countries whose data is finer than wanted: joined into regions, by the data's region name: [id, Chinese, Japanese]
const UK = { Scotland: ['GB-SCT', '苏格兰', 'スコットランド'], Wales: ['GB-WLS', '威尔士', 'ウェールズ'], 'Northern Ireland': ['GB-NIR', '北爱尔兰', '北アイルランド'], 'North East': ['GB-NE', '东北英格兰', 'ノース・イースト'], 'North West': ['GB-NW', '西北英格兰', 'ノース・ウェスト'], 'Yorkshire and the Humber': ['GB-YH', '约克郡-亨伯', 'ヨークシャー・アンド・ザ・ハンバー'], 'East Midlands': ['GB-EM', '东米德兰兹', 'イースト・ミッドランズ'], 'West Midlands': ['GB-WM', '西米德兰兹', 'ウェスト・ミッドランズ'], East: ['GB-EE', '东英格兰', 'イースト・オブ・イングランド'], 'Greater London': ['GB-LDN', '大伦敦', 'グレーター・ロンドン'], 'South East': ['GB-SE', '东南英格兰', 'サウス・イースト'], 'South West': ['GB-SW', '西南英格兰', 'サウス・ウェスト'] };
const FR = { 'Hauts-de-France': ['FR-HDF', '上法兰西', 'オー＝ド＝フランス'], 'Grand Est': ['FR-GES', '大东部', 'グラン・テスト'], "Provence-Alpes-Côte-d'Azur": ['FR-PAC', '普罗旺斯-阿尔卑斯-蓝色海岸', 'プロヴァンス＝アルプ＝コート・ダジュール'], 'Auvergne-Rhône-Alpes': ['FR-ARA', '奥弗涅-罗讷-阿尔卑斯', 'オーヴェルニュ＝ローヌ＝アルプ'], 'Nouvelle-Aquitaine': ['FR-NAQ', '新阿基坦', 'ヌーヴェル＝アキテーヌ'], Occitanie: ['FR-OCC', '奥克西塔尼', 'オクシタニー'], 'Bourgogne-Franche-Comté': ['FR-BFC', '勃艮第-弗朗什-孔泰', 'ブルゴーニュ＝フランシュ＝コンテ'], 'Pays de la Loire': ['FR-PDL', '卢瓦尔河地区', 'ペイ・ド・ラ・ロワール'], Bretagne: ['FR-BRE', '布列塔尼', 'ブルターニュ'], Normandie: ['FR-NOR', '诺曼底', 'ノルマンディー'], Corse: ['FR-COR', '科西嘉', 'コルス'], 'Centre-Val de Loire': ['FR-CVL', '中央-卢瓦尔河谷', 'サントル＝ヴァル・ド・ロワール'], 'Île-de-France': ['FR-IDF', '法兰西岛', 'イル＝ド＝フランス'] };
const IT = { "Valle d'Aosta": ['IT-23', '瓦莱达奥斯塔', 'ヴァッレ・ダオスタ'], Piemonte: ['IT-21', '皮埃蒙特', 'ピエモンテ'], Lombardia: ['IT-25', '伦巴第', 'ロンバルディア'], 'Trentino-Alto Adige': ['IT-32', '特伦蒂诺-上阿迪杰', 'トレンティーノ＝アルト・アディジェ'], Liguria: ['IT-42', '利古里亚', 'リグーリア'], 'Emilia-Romagna': ['IT-45', '艾米利亚-罗马涅', 'エミリア＝ロマーニャ'], Marche: ['IT-57', '马尔凯', 'マルケ'], Veneto: ['IT-34', '威尼托', 'ヴェネト'], 'Friuli-Venezia Giulia': ['IT-36', '弗留利-威尼斯朱利亚', 'フリウリ＝ヴェネツィア・ジュリア'], Abruzzo: ['IT-65', '阿布鲁佐', 'アブルッツォ'], Molise: ['IT-67', '莫利塞', 'モリーゼ'], Apulia: ['IT-75', '普利亚', 'プッリャ'], Basilicata: ['IT-77', '巴西利卡塔', 'バジリカータ'], Calabria: ['IT-78', '卡拉布里亚', 'カラブリア'], Campania: ['IT-72', '坎帕尼亚', 'カンパニア'], Lazio: ['IT-62', '拉齐奥', 'ラツィオ'], Toscana: ['IT-52', '托斯卡纳', 'トスカーナ'], Sicily: ['IT-82', '西西里', 'シチリア'], Sardegna: ['IT-88', '撒丁', 'サルデーニャ'], Umbria: ['IT-55', '翁布里亚', 'ウンブリア'] };
const ES = { Ceuta: ['ES-CE', '休达', 'セウタ'], Melilla: ['ES-ML', '梅利利亚', 'メリリャ'], 'Foral de Navarra': ['ES-NC', '纳瓦拉', 'ナバラ'], 'País Vasco': ['ES-PV', '巴斯克', 'バスク'], Aragón: ['ES-AR', '阿拉贡', 'アラゴン'], Cataluña: ['ES-CT', '加泰罗尼亚', 'カタルーニャ'], Extremadura: ['ES-EX', '埃斯特雷马杜拉', 'エストレマドゥーラ'], Andalucía: ['ES-AN', '安达卢西亚', 'アンダルシア'], Galicia: ['ES-GA', '加利西亚', 'ガリシア'], 'Castilla y León': ['ES-CL', '卡斯蒂利亚-莱昂', 'カスティーリャ・イ・レオン'], Valenciana: ['ES-VC', '巴伦西亚', 'バレンシア'], Murcia: ['ES-MC', '穆尔西亚', 'ムルシア'], Asturias: ['ES-AS', '阿斯图里亚斯', 'アストゥリアス'], Cantabria: ['ES-CB', '坎塔布里亚', 'カンタブリア'], 'Canary Is.': ['ES-CN', '加那利群岛', 'カナリア諸島'], 'Islas Baleares': ['ES-IB', '巴利阿里群岛', 'バレアレス諸島'], 'La Rioja': ['ES-RI', '拉里奥哈', 'ラ・リオハ'], 'Castilla-La Mancha': ['ES-CM', '卡斯蒂利亚-拉曼恰', 'カスティーリャ＝ラ・マンチャ'], Madrid: ['ES-MD', '马德里', 'マドリード'] };

// keep: which pieces to draw, by a point of theirs (far-off islands would shrink the country to a corner)
const COUNTRIES = {
  japan: { code: 'JPN', keep: ([x, y]) => !(x > 138 && y < 32) }, // without the Ogasawara islands
  korea: { code: 'KOR' },
  india: { code: 'IND' },
  thailand: { code: 'THA' },
  uk: { code: 'GBR', join: UK, by: (p) => (p.geonunit === 'England' ? p.region : p.geonunit) },
  france: { code: 'FRA', join: FR }, // without the overseas regions
  germany: { code: 'DEU' },
  italy: { code: 'ITA', join: IT },
  spain: { code: 'ESP', join: ES },
  netherlands: { code: 'NLD', drop: /^NL-BQ/ }, // without the Caribbean islands
  russia: { code: 'RUS', drop: /^UA-/ }, // the data files Crimea here; its codes are Ukrainian
  usa: { code: 'USA', projection: geoAlbersUsa() }, // Alaska and Hawaii drawn beside the others
  canada: { code: 'CAN' },
  mexico: { code: 'MEX' },
  brazil: { code: 'BRA', keep: ([x]) => x < -33.5 },
  australia: { code: 'AUS', keep: ([x, y]) => x < 155 && y > -45 },
  southafrica: { code: 'ZAF', keep: ([, y]) => y > -40 },
};
for (const [kind, c] of Object.entries(COUNTRIES)) {
  const groups = new Map();
  for (const f of divisions) {
    const p = f.properties;
    if (p.adm0_a3 !== c.code || c.drop?.test(p.iso_3166_2) || (!c.join && DROP_NAMES(p))) continue;
    const key = (c.by ?? ((q) => q.region))(p);
    const joined = c.join?.[key];
    if (c.join && !joined) { console.log('  left out:', kind, p.name, key); continue; }
    const parts = (f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates).filter((q) => !c.keep || c.keep(q[0][0]));
    if (!parts.length) continue;
    const id = joined ? joined[0] : p.iso_3166_2;
    const names = joined ? { zh: joined[1], ja: joined[2], en: key } : { zh: NAMES[id]?.[0] ?? p.name_zh, ja: NAMES[id]?.[1] ?? p.name_ja, en: p.name };
    const g = groups.get(id) ?? { names, features: [] };
    if (!joined && !g.label) g.label = LABEL_AT[id] ?? [p.longitude, p.latitude];
    g.features.push({ ...f, geometry: { type: 'MultiPolygon', coordinates: parts } });
    groups.set(id, g);
  }
  const [[w, s], [e, n]] = geoBounds({ type: 'FeatureCollection', features: [...groups.values()].flatMap((g) => g.features) });
  build(kind, groups, c.projection ?? geoAzimuthalEqualArea().rotate([-(w + (e < w ? e + 360 : e)) / 2, -(s + n) / 2]), 1400, 0.3, true);
}
