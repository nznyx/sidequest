import type { Place, FavoritesLayer, State } from './types.ts'
type Tags = { class?: unknown; subclass?: unknown }
type Venue = GeoJSON.Feature & { layer?: { id: string } }
const sports = [
  'pitch',
  'fitness_centre',
  'fitness_station',
  'sports_centre',
  'sports_center',
  'gym',
  'sports',
]
const parks = ['park', 'garden', 'nature_reserve', 'recreation_ground', 'national_park']
export const isAlley = (name: string) => /(?:^|\s)аллея(?:\s|$)/iu.test(name)
export const isSport = (p: Tags) =>
  sports.includes(String(p.class || '')) || sports.includes(String(p.subclass || ''))
export const isPark = (p: Tags) =>
  parks.includes(String(p.class || '')) || parks.includes(String(p.subclass || ''))

export function preset(kind: string, name = '', subclass = '') {
  const has = (...options: string[]) => options.includes(kind) || options.includes(subclass)
  if (has('atm', 'bank') || /банк|bank/i.test(name)) return 'other'
  if (
    has('outpost', 'pickup', 'post', 'post_office', 'parcel_locker', 'pick_up') ||
    /ozon|озон|сдэк|cdek|wildberries|вайлдбер|яндекс.?маркет|^вб$|^wb$/i.test(name)
  )
    return 'parcel'
  if (/буше|вольчек|цех.?85|британские пекарни/i.test(name)) return 'coffee'
  if (/теремок|мама.?рома|mama.?roma|ростикс|rostic|бургер.?кинг|burger.?king|вкусно.*точка/i.test(name))
    return 'food'
  if (has('pharmacy') || /аптек|столл?ичк[аи]/iu.test(name)) return 'pharmacy'
  if (has('gift', 'gift_shop', 'souvenir') || /подарк|сувенир/i.test(name)) return 'gift'
  if (/магнит|пят[ёе]рочка|вкус.?вилл|лента|дикси|фик[сc].?прайс|fix.?price|цветы/i.test(name))
    return 'shopping'
  if (/спорт(?:ивная)?[ -]?(площад|зал)|тренаж[её]рн|фитнес|gym/i.test(name) || has(...sports))
    return 'workout'
  if (has('restaurant', 'fast_food', 'bar', 'pub', 'food_court', 'ice_cream')) return 'food'
  if (has('cafe', 'bakery', 'coffee_shop')) return 'coffee'
  if (has(...parks, 'playground') || isAlley(name)) return 'walk'
  if (has('museum', 'cinema', 'theatre', 'attraction')) return 'date'
  if (
    has(
      'grocery',
      'supermarket',
      'convenience',
      'mall',
      'shop',
      'clothing',
      'clothing_store',
      'butcher',
      'alcohol_shop',
      'books',
    )
  )
    return 'shopping'
  return 'other'
}

export function searchTerm(q: string) {
  return q
    .trim()
    .replace(/^(?:аптек[аи] +)?столл?ичк[аи]$/iu, 'Столички')
    .replace(/^(пвз *)?(вб|wb|вайлдберриз)$/iu, 'Wildberries')
    .replace(/(пвз\s*)?(озон|ozon)(\s*пвз)?/iu, 'Ozon')
}

export async function searchPlaces(query: Record<string, string | number>, signal: AbortSignal) {
  const res = await fetch(
    'https://photon.komoot.io/api/?' +
      new URLSearchParams({
        lang: 'default',
        ...Object.fromEntries(Object.entries(query).map(([k, v]) => [k, String(v)])),
      }),
    {
      signal: AbortSignal.any([signal, AbortSignal.timeout(9000)]),
      referrerPolicy: 'no-referrer',
    },
  )
  if (!res.ok) throw Error('Поиск недоступен.')
  const { features }: { features: GeoJSON.Feature<GeoJSON.Point, Record<string, string>>[] } =
    await res.json()
  return features
    .filter((f) => f.geometry?.type === 'Point')
    .map(({ geometry, properties: p }) => {
      const [lng, lat] = geometry.coordinates
      const street = [p.street, p.housenumber].filter(Boolean).join(' ')
      const name = p.name || street || p.city || p.country
      const info = [...new Set([street, p.city, p.country].filter((s) => s && s !== name))].join(', ')
      return {
        lng,
        lat,
        name,
        info,
        address: info.slice(0, 300),
        preset: preset(p.osm_value, name, p.osm_key),
      }
    })
    .filter((p) => p.name)
}

export const clean = (s = '') =>
  s
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/[^\p{L}\p{N}]/gu, '')
export const coordinates = (p: Place) => p.lng.toFixed(5) + ',' + p.lat.toFixed(5)
export const samePlace = (a: Place | null | undefined, b: Place | null | undefined) =>
  a && b && coordinates(a) === coordinates(b)
const aliases = [
  ['столички', 'столичка', 'столлички', 'столличка', 'аптекистолички', 'аптекастолички'],
  ['цех85', 'tseh85', 'ceh85'],
  ['озон', 'ozon', 'пвзозон', 'пвзozon'],
  ['вб', 'wb', 'вайлдберриз', 'вайлдберрис', 'wildberries', 'пвзwildberries'],
  ['сдэк', 'cdek'],
  ['мамарома', 'mamaroma'],
  ['гиперлента', 'лентагипер', 'лентагипермаркет', 'лента'],
  ['суперлента', 'лентасупер', 'лентасупермаркет'],
  ['булочныефвольчека', 'булочнаяфвольчека', 'булочныевольчека', 'фвольчека', 'вольчек', 'вольчека'],
  ['элитджим', 'elitegym'],
  ['цветыоптрозница', 'цветыоптомиврозницу', 'цветыоптирозница'],
  ['фикспрайс', 'fixprice'],
  ['ростикс', 'rostics', 'ростикc'],
  ['бургеркинг', 'burgerking'],
  ['спортивныеплощадки', 'спортплощадка', 'спортивнаяплощадка', 'pitch'],
  ['буше', 'bushe'],
  ['яндексмаркет', 'yandexmarket'],
]
const index = new Map(aliases.flatMap((group) => group.map((s) => [s, group[0]])))
export function brand(name: string) {
  const key = clean(name)
  if (key.includes('вольчек')) return 'булочныефвольчека'
  return index.get(key) || key
}
export function mergeFavorites({ family, personal }: State['favorites']): FavoritesLayer {
  const names = new Set([...family.names, ...personal.names].map(brand).filter(Boolean))
  const points = new Map<string, Place>()
  for (const [scope, group] of Object.entries({ family, personal })) {
    for (const p of group.points)
      points.set(brand(p.name) + coordinates(p), { ...p, scope, custom: true, icon: glyph(p) })
  }
  return { names, points: [...points.values()], greenSpaces: personal.greenSpaces !== false }
}
export function glyph(p: Pick<Place, 'name' | 'preset' | 'color'>) {
  const presets: Record<string, string> = {
    parcel: 'parcel',
    shopping: 'store',
    pharmacy: 'med',
    date: 'sight',
    walk: 'park',
    workout: 'sport',
    gift: 'gift',
    coffee: 'coffee',
    food: 'food',
    other: 'sight',
  }
  const icon = presets[p.preset || ''] || 'store'
  if (p.color) return icon + ':' + p.color
  if (icon === 'parcel') return ({ озон: 'ozon', вб: 'wb' } as Record<string, string>)[brand(p.name)] || icon
  return icon
}
// A selected map symbol should keep the icon drawn by the base layer, even
// when the most useful mission preset for the place differs from its class.
export const venueIcons = {
  coffee: ['cafe', 'bakery', 'ice_cream'],
  food: ['restaurant', 'fast_food', 'bar', 'pub'],
  med: ['pharmacy', 'hospital', 'doctors', 'dentist', 'veterinary'],
  parcel: ['post', 'outpost', 'parcel_locker', 'post_office'],
  sight: ['museum', 'theatre', 'cinema', 'attraction', 'art_gallery', 'library', 'escape_game'],
  sport: sports,
  park: [...parks, 'playground'],
  gift: ['gift', 'gift_shop', 'souvenir'],
}
const iconByClass = new Map(
  Object.entries(venueIcons).flatMap(([icon, kinds]) => kinds.map((kind) => [kind, icon])),
)
export function matchBrand(names: Set<string>, p: Pick<Place, 'name' | 'sport'>) {
  if (!p.name || /банк|bank/i.test(p.name)) return false
  if (p.sport && names.has('спортивныеплощадки')) return true
  return names.has(brand(p.name))
}
export function fromFeature(f: Venue): Place | null {
  const { properties: p } = f
  if (!p) return null
  const sport = isSport(p)
  const name = p['name:ru'] || p.name || (sport ? 'Спортивная площадка' : '')
  if (!name || f.geometry.type !== 'Point') return null
  const [lng, lat] = f.geometry.coordinates
  const type = p.preset || preset(p.class, name, p.subclass || '')
  const icon =
    f.layer?.id === 'venues'
      ? iconByClass.get(p.class || '') || 'store'
      : p.icon || glyph({ name, preset: type })
  return {
    lng,
    lat,
    name,
    address: p.address,
    preset: type,
    sport,
    icon,
    ...(p.custom && { id: p.id, scope: p.scope, custom: true, color: p.color }),
  }
}
export const yandex = (p: Place) => 'https://yandex.ru/maps/?rtext=~' + p.lat + ',' + p.lng + '&rtt=pd'
