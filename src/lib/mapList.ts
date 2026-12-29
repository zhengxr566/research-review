/** The base maps a map network can use: one file each in src/maps, made by scripts/build-maps.mjs */
export const MAPS = {
  world: '世界地图（按国家）',
  china: '中国地图（按省）',
  japan: '日本地图（按都道府县）',
  korea: '韩国地图（按道、广域市）',
  india: '印度地图（按邦）',
  thailand: '泰国地图（按府）',
  uk: '英国地图（按地区）',
  france: '法国地图（按大区）',
  germany: '德国地图（按州）',
  italy: '意大利地图（按大区）',
  spain: '西班牙地图（按自治区）',
  netherlands: '荷兰地图（按省）',
  russia: '俄罗斯地图（按联邦主体）',
  usa: '美国地图（按州）',
  canada: '加拿大地图（按省）',
  mexico: '墨西哥地图（按州）',
  brazil: '巴西地图（按州）',
  australia: '澳大利亚地图（按州）',
  southafrica: '南非地图（按省）',
} as const;
export type MapKind = keyof typeof MAPS;
