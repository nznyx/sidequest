import type { Place, Plan, Sky, CityMap } from './types.ts'
import type {
  LngLatBounds,
  FilterSpecification,
  ExpressionSpecification,
  GeoJSONSource,
  MapSourceDataEvent,
  MapGeoJSONFeature,
  MapLibreEvent,
} from 'maplibre-gl'
import { dimensions } from '../server/plan.ts'
import { floorParts } from './interior.ts'
import { rect, side } from '../server/geometry.ts'

const rad = Math.PI / 180
const mLat = 111320
const mLng = (lat: number) => Math.cos(lat * rad) * mLat
const collection = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({
  type: 'FeatureCollection',
  features,
})
const polygon = (coordinates: number[][][], properties = {}): GeoJSON.Feature<GeoJSON.Polygon> => ({
  type: 'Feature',
  geometry: { type: 'Polygon', coordinates },
  properties,
})
function nearby(bounds: LngLatBounds, lng: number, lat: number, d = 0) {
  return (
    lng >= bounds.getWest() - d &&
    lng <= bounds.getEast() + d &&
    lat >= bounds.getSouth() - d &&
    lat <= bounds.getNorth() + d
  )
}
function lamps(map: CityMap) {
  const bounds = map.getBounds()
  const scale = mLng(map.getCenter().lat)
  const result: GeoJSON.Feature[] = []
  const seen = new Set<string | number>()
  const occupied = new Set<string>()
  const filter: FilterSpecification = [
    'in',
    ['get', 'class'],
    [
      'literal',
      ['motorway', 'primary', 'secondary', 'trunk', 'tertiary', 'minor', 'residential', 'pedestrian'],
    ],
  ]
  for (const f of map.querySourceFeatures('city', { sourceLayer: 'transportation', filter })) {
    if (f.properties.brunnel === 'tunnel') continue
    if (f.id && seen.has(f.id)) continue
    if (f.id) seen.add(f.id)
    if (!('coordinates' in f.geometry)) continue
    const { coordinates, type } = f.geometry
    const wide = ['motorway', 'primary', 'trunk', 'secondary'].includes(f.properties.class)
    for (const line of type === 'LineString'
      ? [coordinates]
      : type === 'MultiLineString'
        ? coordinates
        : []) {
      let next = 8
      for (let i = 1; i < line.length; i++) {
        const [x, y] = line[i - 1]
        const dx = (line[i][0] - x) * scale,
          dy = (line[i][1] - y) * mLat
        const len = Math.hypot(dx, dy)
        while (next < len) {
          const shift = wide ? 6.5 : 3.3
          const a = x + (next * dx - dy * shift) / len / scale
          const b = y + (next * dy + dx * shift) / len / mLat
          const id = Math.round((a * scale) / 18) + '/' + Math.round((b * mLat) / 18)
          if (nearby(bounds, a, b, 0.0004) && !occupied.has(id)) {
            result.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [a, b] }, properties: {} })
            occupied.add(id)
          }
          if (result.length > 1600) return result
          next += wide ? 37 : 56
        }
        next -= len
      }
    }
  }
  return result
}
export function localLighting(map: CityMap, sky: Sky) {
  let dirty = true
  function redraw() {
    if (!dirty || !map.getSource('glow') || !map.isSourceLoaded('city')) return
    dirty = false
    const level = map.getZoom()
    const lit = level >= 13.6 && ['sunset', 'dusk', 'night'].includes(sky.theme)
    map.getSource<GeoJSONSource>('glow')!.setData(collection(lit ? lamps(map) : []))
  }
  function move() {
    dirty = true
  }
  map.on('moveend', move)
  map.on('idle', redraw)
  redraw()
  return () => {
    map.off('moveend', move)
    map.off('idle', redraw)
  }
}

export const insideFloor = (zoom: number, active: boolean) => zoom >= (active ? 18.1 : 18.4)

// Zoom drives the normal reveal. A late tile also needs a time ramp if the
// camera has already reached street level. Shared IDs span adjacent tiles.
export function animateBuildings(map: CityMap) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return () => {}
  const seen = new Set<string | number>()
  const growing = new Map<string | number, number>()
  let frame: number | null
  function tick(now: number) {
    frame = null
    for (const [id, start] of growing) {
      const feature = { source: 'city', sourceLayer: 'building', id }
      const t = Math.max(0, (now - start) / 420)
      if (t >= 1) {
        map.removeFeatureState(feature)
        growing.delete(id)
      } else {
        map.setFeatureState(feature, { rise: t * t * (3 - 2 * t) })
      }
    }
    if (growing.size) frame = requestAnimationFrame(tick)
  }
  function loaded({ sourceId, tile }: MapSourceDataEvent) {
    if (sourceId !== 'city' || tile?.state !== 'loaded' || tile.tileID.canonical.z !== 14) return
    const buildings: MapGeoJSONFeature[] = []
    tile.querySourceFeatures(buildings, { sourceLayer: 'building' })
    const now = performance.now()
    for (const { id } of buildings) {
      if (id == null || seen.has(id)) continue
      if (seen.size >= 8192) seen.delete(seen.values().next().value!)
      seen.add(id)
      if (map.getZoom() <= 14) continue
      growing.set(id, now)
      map.setFeatureState({ source: 'city', sourceLayer: 'building', id }, { rise: 0 })
    }
    if (growing.size && !frame) frame = requestAnimationFrame(tick)
  }
  map.on('sourcedata', loaded)
  return () => {
    map.off('sourcedata', loaded)
    if (frame) cancelAnimationFrame(frame)
  }
}

export function projectPlan(home: Place, plan: Plan) {
  const { width, height } = dimensions(plan.floors.flatMap((f) => f.rooms))
  const a = plan.angle * rad,
    c = Math.cos(a),
    s = Math.sin(a)
  return (x = width / 2, y = height / 2): [number, number] => {
    const dx = x - width / 2,
      dy = y - height / 2
    return [
      home.lng + (plan.east + c * dx - s * dy) / mLng(home.lat),
      home.lat + (plan.north - s * dx - c * dy) / mLat,
    ]
  }
}

export function floorPlacement(plan: Plan, level: number | undefined) {
  const floor = plan.floors.find((f) => f.level === level) || plan.floors[0]
  const elevation = (floor.level - 1) * plan.floorHeight
  return { floor, elevation, altitude: (z: number) => elevation + z }
}

// Evaluate in the camera update itself, never jump the camera after moveend.
// Ease back down at street scale and when panning away from the building.
export function cameraElevation(zoom: number, distance: number, height: number) {
  function ramp(t: number) {
    t = Math.max(0, Math.min(1, t))
    return t * t * (3 - 2 * t)
  }
  return height * ramp((zoom - 16.8) / 1.6) * ramp((190 - distance) / 90)
}

export function interiorFeatures(home: Place, plan: Plan, level: number | undefined, editing = false) {
  const { floor, altitude } = floorPlacement(plan, level)
  const project = projectPlan(home, plan)
  const features = floorParts(floor, plan.floorHeight, editing).map(
    ({ room, object, ring, base, top, color }) => {
      const corners = ring.map(([x, y]) => project(x, y))
      return polygon([[...corners, corners[0]]], {
        room: room.id,
        level: floor.level,
        object: object?.id || '',
        color,
        base: altitude(base),
        height: altitude(top),
      })
    },
  )
  return collection(features)
}

// A tile may batch several separate buildings in one MultiPolygon. Slice only
// the component under the home, keeping its courtyards and its neighbours.
export function buildingSection(features: GeoJSON.Feature[], center: number[], elevation: number) {
  const scale = mLng(center[1])
  const local = ([lng, lat]: number[]) => [(lng - center[0]) * scale, (lat - center[1]) * mLat]
  const point = ([x, y]: number[]) => [center[0] + x / scale, center[1] + y / mLat]
  const result: GeoJSON.Feature[] = []
  let found = false
  for (const { geometry, properties } of features) {
    if (geometry.type !== 'MultiPolygon' && geometry.type !== 'Polygon') continue
    const buildings = geometry.type === 'MultiPolygon' ? geometry.coordinates : [geometry.coordinates]
    for (const rings of buildings) {
      const metric = rings.map((ring) => ring.slice(0, -1).map(local))
      if (side(metric[0], [0, 0]) < 0 || metric.slice(1).some((hole) => side(hole, [0, 0]) >= 0)) {
        result.push(
          polygon(rings, {
            base: properties?.render_min_height || 0,
            height: properties?.render_height || 6,
            render_height: properties?.render_height || 6,
          }),
        )
        continue
      }
      found = true
      const top = Math.max(0.035, elevation)
      result.push(polygon(rings, { base: 0, height: top, color: '#677084' }))
      // Give the cut edge a narrow lip, just below the floor finish.
      for (const ring of metric) {
        ring.forEach(([x, y], i) => {
          const [u, v] = ring[(i + 1) % ring.length]
          const d = Math.hypot(u - x, v - y)
          if (d < 0.01) return
          const a = (0.045 * (v - y)) / d,
            b = (0.045 * (x - u)) / d
          const edge = [
            [x + a, y + b],
            [u + a, v + b],
            [u - a, v - b],
            [x - a, y - b],
            [x + a, y + b],
          ]
          result.push(
            polygon([edge.map(point)], {
              base: Math.max(0, top - 0.12),
              height: top + 0.045,
              color: '#b4bdcb',
            }),
          )
        })
      }
    }
  }
  return found ? result : []
}

export function showBuilding(
  map: CityMap,
  home: Place | undefined,
  plan: Plan | null | undefined,
  level: number | undefined,
) {
  const visible: FilterSpecification = ['!=', ['get', 'hide_3d'], true]
  const base = map.getSource<GeoJSONSource>('buildingSection')!
  function labels(opacity: number | unknown[]) {
    for (const id of ['number', 'street', 'venues']) map.setPaintProperty(id, 'text-opacity', opacity)
    map.setPaintProperty('venues', 'icon-opacity', opacity)
  }
  if (!home || !plan) {
    map.setFilter('towers', visible)
    map.setFilter('homeShell', ['==', ['literal', true], false])
    labels(1)
    base.setData(collection([]))
    return
  }
  const project = projectPlan(home, plan)
  const center = project()
  const distance: ExpressionSpecification = ['distance', { type: 'Point', coordinates: center }]
  const match: FilterSpecification = ['all', visible, ['<=', distance, 0.25]]
  const { width, height } = dimensions(plan.floors.flatMap((f) => f.rooms))
  const { elevation } = floorPlacement(plan, level)
  map.setFilter('towers', ['all', visible, ['>', distance, 0.25]])
  map.setFilter('homeShell', match)
  labels([
    'interpolate',
    ['linear'],
    ['zoom'],
    17.65,
    1,
    18.4,
    ['case', ['<=', distance, Math.hypot(width, height) / 2 + 1], 0, 1],
  ])
  function stop() {
    map.off('sourcedata', read)
    map.off('moveend', read)
  }
  function read(e?: MapSourceDataEvent | MapLibreEvent) {
    if (e && 'sourceId' in e && e.sourceId && (e.sourceId !== 'city' || !e.tile)) return false
    if (map.getZoom() < 14 || !map.getBounds().contains(center)) return false
    const buildings = map.querySourceFeatures('city', { sourceLayer: 'building', filter: match })
    const cut = buildingSection(buildings, center, elevation)
    if (!cut.length) return false
    base.setData(collection(cut))
    stop()
    return true
  }
  if (!read()) {
    // A user may import a plan where the vector map has no footprint yet.
    const corners = rect(width, height).map((p) => project(...p))
    base.setData(
      collection([polygon([[...corners, corners[0]]], { base: 0, height: elevation, color: '#677084' })]),
    )
    map.on('sourcedata', read)
    map.on('moveend', read)
  }
  return stop
}
