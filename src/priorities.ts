import type { Place, FavoritesLayer, CityMap } from './types.ts'
import type { GeoJSONSource, VectorTileSource, ExpressionSpecification } from 'maplibre-gl'
import { tiles, tileXY } from './tiles.ts'
import { VectorTile } from '@mapbox/vector-tile'
import Pbf from 'pbf'
import {
  brand,
  coordinates,
  fromFeature,
  glyph,
  isAlley,
  isPark,
  isSport,
  matchBrand,
  searchPlaces,
} from './places.ts'
import { businesses, streetFilter } from './mapStyle.ts'

const data = (points: Place[]): GeoJSON.FeatureCollection => ({
  type: 'FeatureCollection',
  features: points.map(({ lat, lng, ...properties }) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [lng, lat] },
    properties,
  })),
})
export function mergePoints(points: Place[]) {
  const found = new Map<string, Place>()
  const alleys = new Map<string, Place[]>()
  const custom = points.filter((p) => p.custom)
  for (const p of points) {
    const key = brand(p.name) + coordinates(p)
    if (found.has(key)) continue
    // Vector tiles split a named alley into short road segments.
    if (p.alley) {
      const nearby = alleys.get(p.name) || []
      if (
        nearby.some(
          (q) =>
            Math.hypot(
              (q.lat - p.lat) * 111320,
              (q.lng - p.lng) * 111320 * Math.cos((p.lat * Math.PI) / 180),
            ) < 350,
        )
      )
        continue
      nearby.push(p)
      alleys.set(p.name, nearby)
    }
    // A user-added pin takes precedence over nearby imports of the same branch.
    if (
      !p.custom &&
      custom.some(
        (q) =>
          brand(q.name) === brand(p.name) &&
          Math.hypot((q.lat - p.lat) * 111320, (q.lng - p.lng) * 111320 * Math.cos((p.lat * Math.PI) / 180)) <
            32,
      )
    )
      continue
    found.set(key, p)
  }
  return [...found.values()]
}

const nearTile = (x: number, y: number) => tileXY(x, y, 14).map(Math.floor)
function visibleTiles(map: CityMap) {
  const b = map.getBounds()
  const [left, top] = nearTile(b.getWest(), b.getNorth())
  const [right, bottom] = nearTile(b.getEast(), b.getSouth())
  const { lng, lat } = map.getCenter()
  const [x, y] = nearTile(lng, lat)
  const tiles = []
  for (let i = Math.max(x - 1, left, 0); i <= Math.min(x + 1, right, 16383); i++)
    for (let j = Math.max(y - 1, top, 0); j <= Math.min(y + 1, bottom, 16383); j++)
      tiles.push({ x: i, y: j, key: i + '/' + j, offset: Math.abs(i - x) + Math.abs(j - y) })
  return tiles.sort((a, b) => a.offset - b.offset)
}
function relevant(names: Set<string>, p: Record<string, unknown>, greenSpaces: boolean) {
  const name = String(p['name:ru'] || p.name || '')
  if (name && (p.class === 'pharmacy' || p.subclass === 'pharmacy')) return true
  if (greenSpaces && name && (isPark(p) || isAlley(name))) return true
  const sport = isSport(p)
  return (name || sport) && matchBrand(names, { name: name || 'Спортивная площадка', sport })
}

export function alleyPoint(feature: GeoJSON.Feature) {
  if (!feature.properties || !('coordinates' in feature.geometry)) return null
  const name = feature.properties['name:ru'] || feature.properties.name
  if (!name || !isAlley(name)) return null
  const { type, coordinates } = feature.geometry
  const line = type === 'MultiLineString' ? coordinates[0] : type === 'LineString' ? coordinates : null
  if (!line || line.length < 2) return null
  const i = Math.floor(line.length / 2)
  const [a, b] = [line[i - 1], line[i]]
  return { name, lng: (a[0] + b[0]) / 2, lat: (a[1] + b[1]) / 2, preset: 'walk', icon: 'park', alley: true }
}

// OpenFreeMap includes most named venues only at z14. Reuse the visible vector
// tiles up close. From farther away request just the centre and adjacent tiles.
export function priorities(
  map: CityMap,
  { names, points, greenSpaces }: FavoritesLayer,
  onReady: (points: Place[]) => void,
) {
  const cache = new Map<string, Place[]>()
  const imports = new Map<string, Place[]>()
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined,
    delay: ReturnType<typeof setTimeout> | undefined,
    last = 0,
    inflight = false,
    loaded: Place[] = [],
    signature: string | null = null,
    excluded: string | null = null,
    needsUpdate = true
  let selected: Place | null | undefined,
    normal: ExpressionSpecification = businesses
  function select(point?: Place | null) {
    selected = point
    const active = !!point?.icon
    map.getSource<GeoJSONSource>('selection')?.setData(data(active ? [point] : []))
    const keep: ExpressionSpecification | null = active
      ? ['>', ['distance', { type: 'Point', coordinates: [point.lng, point.lat] }], 1.2]
      : null
    map.setFilter('priority', keep)
    map.setFilter('venues', keep ? ['all', normal, keep] : normal)
  }
  function rank(p: Place) {
    if (p.custom) return 0
    if (p.sport) return 3
    if (p.preset !== 'pharmacy') return 1
    // Keep preferred pharmacy chains visible when several shops share a building.
    const chain = brand(p.name)
    return chain === 'столички' || names.has(chain) ? 0.5 : 2
  }
  function display() {
    if (controller.signal.aborted || !map.getSource('priorities')) return
    const relevantPoints = mergePoints([
      ...points,
      ...loaded,
      ...[...imports.values()].flat(),
      ...[...cache.values()].flat(),
    ])
    const key = relevantPoints.map((p) => coordinates(p) + p.name).join('|')
    if (signature === key) return
    signature = key
    onReady(relevantPoints)
    map
      .getSource<GeoJSONSource>('priorities')!
      .setData(data(relevantPoints.map((p) => ({ ...p, priority: rank(p) }))))
    const alleys = [...new Set(relevantPoints.filter((p) => p.alley).map((p) => p.name))]
    map.setFilter(
      'street',
      alleys.length
        ? [
            'all',
            streetFilter,
            ['!', ['in', ['coalesce', ['get', 'name:ru'], ['get', 'name']], ['literal', alleys]]],
          ]
        : streetFilter,
    )
    const omit = [...new Set(relevantPoints.filter((p) => !p.custom).map((p) => p.name))].sort()
    if (excluded !== JSON.stringify(omit)) {
      excluded = JSON.stringify(omit)
      normal = omit.length
        ? [
            'all',
            businesses,
            ['!', ['in', ['coalesce', ['get', 'name:ru'], ['get', 'name']], ['literal', omit]]],
          ]
        : businesses
      select(selected)
    }
  }
  async function loadTiles() {
    if (inflight || map.getZoom() < 11.4 || map.getZoom() >= 14) return
    const template = map.getSource<VectorTileSource>('city')?.tiles?.[0]
    if (!template?.startsWith('https://tiles.openfreemap.org/')) return
    inflight = true
    const queue = visibleTiles(map).filter((t) => !cache.has(t.key))
    const worker = async () => {
      while (queue.length && !controller.signal.aborted && map.getZoom() >= 11.4 && map.getZoom() < 14) {
        const { x, y, key } = queue.shift()!
        try {
          const url = template.replace('{z}', '14').replace('{x}', String(x)).replace('{y}', String(y))
          const res = await tiles.read(url, controller.signal, 'low')
          const { poi: layer, transportation_name: roads } = new VectorTile(
            new Pbf(new Uint8Array(await res.arrayBuffer())),
          ).layers
          const found = []
          for (let i = 0; i < (layer?.length || 0); i++) {
            const f = layer.feature(i)
            if (f.type !== 1 || !relevant(names, f.properties, greenSpaces)) continue
            const p = fromFeature(f.toGeoJSON(x, y, 14))
            if (p) found.push(p)
          }
          if (greenSpaces)
            for (let i = 0; i < (roads?.length || 0); i++) {
              const f = roads.feature(i)
              if (f.type !== 2 || !isAlley(String(f.properties['name:ru'] || f.properties.name || '')))
                continue
              const point = alleyPoint(f.toGeoJSON(x, y, 14))
              if (point) found.push(point)
            }
          if (cache.size >= 20) cache.delete(cache.keys().next().value!)
          cache.set(key, found)
          display()
        } catch {
          /* Base tiles and saved locations are independent of this enhancement. */
        }
      }
    }
    await Promise.all([worker(), worker()])
    inflight = false
  }
  function loadedTiles() {
    if (!needsUpdate || map.getZoom() < 14 || !map.getSource('priorities') || !map.isSourceLoaded('city'))
      return
    needsUpdate = false
    const found = []
    for (const f of map.querySourceFeatures('city', { sourceLayer: 'poi' })) {
      if (!relevant(names, f.properties, greenSpaces)) continue
      const p = fromFeature(f)
      if (p) found.push(p)
    }
    if (greenSpaces)
      for (const f of map.querySourceFeatures('city', { sourceLayer: 'transportation_name' })) {
        const point = alleyPoint(f)
        if (point) found.push(point)
      }
    loaded = found
    display()
  }
  // Some pickup brands are absent from OpenMapTiles. Fetch at most one
  // coarse, cached public query per four seconds, without submitting user lists.
  function pickups() {
    clearTimeout(delay)
    if (map.getZoom() < 11.4) return
    const { lng, lat } = map.getCenter()
    const x = Math.round(lng * 25) / 25,
      y = Math.round(lat * 50) / 50
    const bbox = [
      Math.max(-180, x - 0.05),
      Math.max(-85.051, y - 0.025),
      Math.min(180, x + 0.05),
      Math.min(85.051, y + 0.025),
    ]
      .map((n) => n.toFixed(3))
      .join(',')
    const query = ['Ozon', 'Wildberries'].find((q) => names.has(brand(q)) && !imports.has(q + bbox))
    if (!query) return
    delay = setTimeout(
      async () => {
        last = Date.now()
        try {
          const results = await searchPlaces({ q: query, bbox, limit: 30 }, controller.signal)
          if (controller.signal.aborted) return
          const hits = results
            .filter((p) => p.preset === 'parcel' && brand(p.name) === brand(query))
            .map((p) => ({ ...p, icon: glyph(p) }))
          if (imports.size >= 16) imports.delete(imports.keys().next().value!)
          imports.set(query + bbox, hits)
          display()
          pickups()
        } catch {
          /* Custom pickup points remain usable offline. */
        }
      },
      Math.max(900, last + 4000 - Date.now()),
    )
  }
  function move() {
    needsUpdate = true
    clearTimeout(timer)
    timer = setTimeout(loadTiles, 500)
    pickups()
  }
  function start() {
    if (!map.getSource('priorities')) return
    display()
    move()
    loadedTiles()
  }
  map.on('moveend', move)
  map.on('idle', loadedTiles)
  map.on('style.load', start)
  start()
  function stop() {
    controller.abort()
    clearTimeout(timer)
    clearTimeout(delay)
    map.off('moveend', move)
    map.off('idle', loadedTiles)
    map.off('style.load', start)
  }
  return { select, stop }
}
