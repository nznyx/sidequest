import type {
  Action,
  Report,
  Place,
  FavoritesLayer,
  Selection,
  Mission,
  Pin,
  Plan,
  Sky,
  MapControls,
  CityMap,
} from './types.ts'
type Coordinates = Pick<Place, 'lat' | 'lng'>
type PickPin = (point: Pin | { place: Place; tasks?: never; slot?: never; type?: never }) => void
interface CityProps {
  control: React.RefObject<MapControls>
  points: Pin[]
  onPick: PickPin
  report: Report
  picking: boolean
  pickIndoor: boolean
  mode: string
  sky: Sky
  onArea: (area: string) => void
  onReady: (map: CityMap | null) => void
  venue?: Place | null
  favorites: FavoritesLayer
  home?: Place
  plan?: Plan | null
  level?: number
  setLevel: (level: number) => void
  homeTasks: Mission[]
  openMission: ((m: Mission) => void) | null
  enterHome: (s?: Selection) => void
  editing: boolean
  selection: Selection | null
  onLeave: Action
  onHome: Action
}
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Globe2,
  House,
  Boxes,
  Plus,
  Minus,
  LocateFixed,
  Scan,
  Search,
  ArrowUpRight,
  MapPin,
  LoaderCircle,
} from 'lucide-react'
import maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { clean, brand, coordinates, fromFeature, glyph, searchPlaces, searchTerm } from './places.ts'
import { addPOI } from './poi.ts'
import { cityTile, transformRequest, trackDetail, warmCity } from './tiles.ts'
import { globeTile } from './globe.ts'
import { illuminate, style } from './mapStyle.ts'
import { actionFor, dimensions } from '../server/plan.ts'
import { priorities } from './priorities.ts'
import {
  animateBuildings,
  cameraElevation,
  insideFloor,
  floorPlacement,
  localLighting,
  projectPlan,
  showBuilding,
  interiorFeatures,
} from './scenery.ts'
import { Atmosphere } from './Weather.tsx'
import { FloorSwitch } from './Home.tsx'
import { FloorMarker } from './Floor.tsx'
import { floorTargets, showTarget } from './interior.ts'
import { floorProjection, homeZoom, pickInterior } from './MapHome.tsx'
import { TypeIcon, missionIcon, Close, momentText } from './shared.tsx'

maplibregl.addProtocol('sunlight', globeTile)
maplibregl.addProtocol('citycache', cityTile)

const spb: [number, number] = [30.324, 59.934]
const coords = (p: Coordinates): [number, number] => [p.lng, p.lat]
const noPadding = { top: 0, bottom: 0, left: 0, right: 0 }
const mobile = () => matchMedia('(max-width: 760px)').matches
const sidebar = () =>
  mobile() ? 0 : document.querySelector<HTMLElement>('.dashboard > .panel')?.offsetWidth || 0
function homePadding() {
  if (mobile()) return { ...noPadding, bottom: 36 }
  const panel = document.querySelector<HTMLElement>('.dashboard > .panel')
  const tools = document.querySelector<HTMLElement>('.tools')
  return {
    ...noPadding,
    left: panel ? panel.offsetLeft + panel.offsetWidth : 0,
    right: tools ? tools.parentElement!.clientWidth - tools.offsetLeft : 0,
  }
}
function padding() {
  const narrow = mobile()
  return {
    top: narrow ? 114 : 142,
    left: narrow ? 42 : sidebar() + 117,
    right: narrow ? 80 : 155,
    bottom: 100,
  }
}
function focus(map: CityMap, place: Coordinates, zoom: number, animate = true) {
  // The mobile sheet changes the map height as soon as the editor closes.
  map.resize()
  if (zoom >= 14) warmCity(map, coords(place))
  const p = padding()
  map.easeTo({
    center: coords(place),
    padding: noPadding,
    zoom,
    offset: [(p.left - p.right) / 2, (p.top - p.bottom) / 2],
    duration: animate ? 520 : 0,
  })
}
function frame(map: CityMap, points: Place[], animate: boolean, maxZoom = 16) {
  map.resize()
  if (points.length <= 1)
    return focus(map, points[0] || { lng: spb[0], lat: spb[1] }, points.length ? 15.8 : 14.6, animate)
  const bounds = new maplibregl.LngLatBounds()
  points.forEach((p) => bounds.extend(coords(p)))
  const inset = padding()
  const { clientWidth, clientHeight } = map.getContainer()
  // Even above a short phone sheet, keep enough space for a cluster to split.
  const vertical = Math.max(0, clientHeight - 64)
  inset.top = Math.min(inset.top, vertical)
  inset.bottom = Math.min(inset.bottom, vertical - inset.top)
  // Bounds are fitted flat. Pitch spreads the foreground pins towards the toolbar.
  const width = clientWidth - inset.left - inset.right
  inset.right += Math.max(0, width) * 0.2 * Math.sin((map.getPitch() * Math.PI) / 180)
  const camera = map.cameraForBounds(bounds, { padding: inset, maxZoom })
  if (camera) map.easeTo({ ...camera, padding: noPadding, duration: animate ? 480 : 0 })
}

// Keep distinct, tightly packed addresses accessible when zoomed out. Missions
// at the same address are already grouped, and always share one actual pin.
function nearbyPins(map: CityMap | null, points: Pin[]): Pin[] {
  if (!map || map.getZoom() >= 21 || points.length < 2) return points
  const groups: { x: number; y: number; points: Pin[] }[] = []
  const gap = mobile() ? 43 : 50
  for (const point of points) {
    const { x, y } = map.project(coords(point.place))
    const group = groups.find((g) => Math.abs(g.x - x) < gap && Math.abs(g.y - y) < gap)
    if (group) group.points.push(point)
    else groups.push({ x, y, points: [point] })
  }
  return groups.map(({ points }) => {
    if (points.length === 1) return points[0]
    const places = points.map((p) => p.place)
    const missionCount = points.reduce((sum, p) => sum + (p.tasks?.length ?? 0), 0)
    const mean = (key: 'lat' | 'lng') => places.reduce((sum, p) => sum + p[key], 0) / places.length
    return {
      key: 'near-' + points[0].key,
      type: 'nearby',
      label: missionCount ? 'Приблизить места · Активных миссий: ' + missionCount : 'Приблизить места',
      missionCount,
      places,
      place: { name: '', lat: mean('lat'), lng: mean('lng') },
    }
  })
}

function usePreviews(map: CityMap | null, points: Pin[], enabled: boolean) {
  const [visible, setVisible] = useState<string[]>([])
  const key = points
    .map((p) => [p.key, p.place.lng, p.place.lat, p.tasks?.[0]?.id, p.tasks?.length].join('/'))
    .join(',')
  useEffect(() => {
    if (!map || !enabled) {
      setVisible([])
      return
    }
    const clear = () => setVisible([])
    const update = () => {
      if (map.getZoom() < 14.5) return clear()
      const canvas = map.getContainer()
      const positions = points.map((p) => map.project(coords(p.place)))
      const blocked = positions.map(({ x, y }, i) => [x - 29, y - 64, x + 29, y + (points[i].slot ? 24 : 5)])
      for (const el of document.querySelectorAll('.dashboard > .panel,.tools,.mapTop')) {
        const r = el.getBoundingClientRect()
        blocked.push([r.left - 7, r.top - 7, r.right + 7, r.bottom + 7])
      }
      const show: string[] = []
      points.forEach((p, i) => {
        // A single mission at home gets the same preview as a street mission.
        // With several, the house already has a label and a count.
        if (!p.tasks?.length || (p.slot && p.tasks.length > 1)) return
        const title = p.tasks.length > 1 ? p.place.name : p.tasks[0].title
        const { x, y } = positions[i]
        const bottom = y - (mobile() ? 62 : 69)
        const box = [x - 87, bottom - (title.length > 17 ? 74 : 56), x + 87, bottom + 1]
        if (box[0] < 6 || box[1] < 8 || box[2] > canvas.clientWidth - 6 || box[3] > canvas.clientHeight - 25)
          return
        if (
          blocked.some(([l, t, r, b], j) => j !== i && box[0] < r && box[1] < b && box[2] > l && box[3] > t)
        )
          return
        blocked.push(box)
        show.push(p.key)
      })
      setVisible(show)
    }
    map.on('movestart', clear)
    map.on('moveend', update)
    map.on('resize', update)
    update()
    return () => {
      map.off('movestart', clear)
      map.off('moveend', update)
      map.off('resize', update)
    }
  }, [map, key, enabled])
  return visible
}

function Marker({
  map,
  point,
  onPick,
  active,
  preview,
}: {
  map: CityMap
  point: Pin
  onPick: PickPin
  active: boolean
  preview: boolean
}) {
  const [el] = useState(() => document.createElement('div'))
  const { place, type, label, tasks = [] } = point
  const anchor = point.places ? 'center' : 'bottom'
  const hasMissions = (point.missionCount ?? tasks.length) > 0
  const title =
    point.slot === 'home' && tasks.length
      ? label + ' · ' + (tasks.length === 1 ? tasks[0].title : 'Миссии (' + tasks.length + ')')
      : label
  useEffect(() => {
    const marker = new maplibregl.Marker({ element: el, anchor, subpixelPositioning: true })
      .setLngLat(coords(place))
      .addTo(map)
    return () => {
      marker.remove()
    }
  }, [map, el, anchor, place.lat, place.lng])
  return createPortal(
    <button
      type="button"
      aria-label={title}
      title={preview ? undefined : title}
      className={'pin ' + type + (hasMissions ? ' hasMission' : '') + (active ? ' highlighted' : '')}
      onClick={(e) => {
        e.stopPropagation()
        if (point.places) return frame(map, point.places, true, 21.5)
        onPick(point)
      }}
    >
      <span>
        {point.places ? (
          point.missionCount || <MapPin size={18} />
        ) : (
          <TypeIcon type={type} size={point.slot && !hasMissions ? 18 : 23} />
        )}
      </span>
      {point.slot && <b>{label}</b>}
      {tasks.length > 1 && <i className="pinCount">{tasks.length}</i>}
      {preview && tasks.length > 0 && (
        <em className="pinPreview">
          <strong>{tasks.length > 1 ? place.name : tasks[0].title}</strong>
          <small>
            {tasks.length > 1 ? tasks.length + ' мисс. · ' : tasks[0].together ? 'Вместе · ' : ''}
            {momentText(tasks[0].due)}
          </small>
        </em>
      )}
    </button>,
    el,
  )
}

function IndoorMarkers({
  map,
  home,
  plan,
  level,
  selection,
  missions,
  enterHome,
  openMission,
}: Pick<CityProps, 'level' | 'enterHome' | 'openMission' | 'selection'> & {
  map: CityMap
  home: Place
  plan: Plan
  missions: Mission[]
}) {
  const panel = useRef<HTMLDivElement>(null)
  const { floor } = floorPlacement(plan, level)
  const targets = floorTargets(floor, plan.floorHeight, missions, selection, !!selection?.object)
  useLayoutEffect(() => {
    let fullFloor: number
    function place() {
      const { width, height } = map.transform
      const { project } = floorProjection(map, home, plan, level)
      const zoom = map.getZoom()
      const scale = zoom >= map.getMaxZoom() ? Infinity : 2 ** (zoom - fullFloor)
      const used: number[][] = []
      for (let i = targets.length - 1; i >= 0; i--) {
        const node = panel.current!.children[i] as HTMLElement
        if (!showTarget(targets[i], scale, selection?.room)) {
          node.style.visibility = 'hidden'
          continue
        }
        let { x, y, w } = project(targets[i])
        const radius = targets[i].tasks.length ? 19 : 14
        // Nudge neighbouring badges apart by at most half an icon. At a
        // distant zoom keep only the higher-priority one rather than stack them.
        const overlaps = ([u, v, r]: number[]) => Math.hypot(x - u, y - v) < radius + r - 0.1
        const other = used.find(overlaps)
        if (other) {
          const [u, v, r] = other
          const d = Math.hypot(x - u, y - v)
          if (d >= radius + r - 13) {
            x = u + ((x - u) * (radius + r)) / d
            y = v + ((y - v) * (radius + r)) / d
          }
        }
        const visible = w > 0 && x >= 0 && y >= 0 && x < width && y < height && !used.some(overlaps)
        node.style.visibility = visible ? 'visible' : 'hidden'
        if (!visible) continue
        node.style.transform = `translate(${x - 20}px,${y - 20}px)`
        used.push([x, y, radius])
      }
    }
    function resize() {
      const { left, right } = homePadding()
      fullFloor = homeZoom(map, home, plan, floor, left + right)
      place()
    }
    resize()
    map.on('move', place)
    map.on('resize', resize)
    return () => {
      map.off('move', place)
      map.off('resize', resize)
    }
  }, [map, home, plan, floor, level, selection, targets])
  return (
    <div ref={panel} className="indoorMarkers">
      {targets.map(({ target, name, tasks, kind, selected }) => (
        <button
          key={target.object || target.room}
          title={name}
          aria-label={openMission && tasks.length === 1 ? tasks[0].title : name}
          aria-pressed={selected}
          onClick={() => (tasks.length === 1 && openMission ? openMission(tasks[0]) : enterHome(target))}
        >
          <svg width="40" height="40" viewBox="-24 -24 48 48" aria-hidden="true">
            <FloorMarker
              kind={kind}
              category={tasks.length === 1 ? missionIcon(tasks[0]) : undefined}
              selected={selected}
              count={tasks.length}
              size={tasks.length ? 23 : 21}
            />
          </svg>
        </button>
      ))}
    </div>
  )
}

export function City({
  control,
  points,
  onPick,
  report,
  picking,
  pickIndoor,
  mode,
  sky,
  onArea,
  onReady,
  venue,
  favorites,
  home,
  plan,
  level,
  setLevel,
  homeTasks,
  openMission,
  enterHome,
  editing,
  selection,
  onLeave,
  onHome,
}: CityProps) {
  const [cutaway, setCutaway] = useState(false)
  const [{ zoom }, setView] = useState({ zoom: 15 })
  const world = zoom < 5

  const focusHome = (m: CityMap | null) => {
    const { home, plan, level, center } = scene.current
    if (!m || !center || !home || !plan) return
    const { floor } = floorPlacement(plan, level)
    m.resize()
    const padding = homePadding()
    const zoom = homeZoom(m, home, plan, floor, padding.left + padding.right)
    const near = m.getZoom() > 18 && m.getBounds().contains(center)
    warmCity(m, center.toArray())
    m.easeTo({ center, zoom, pitch: near ? m.getPitch() : 36, padding, duration: near ? 360 : 850 })
  }
  const container = useRef<HTMLDivElement>(null)
  const [map, setMap] = useState<CityMap | null>(null)
  const shown =
    zoom < 8 ? [] : points.map((p) => (cutaway && p.slot === 'home' ? p.street : p)).filter((p) => !!p)
  const visiblePoints = mode === 'list' ? nearbyPins(map, shown) : shown
  const previews = usePreviews(map, visiblePoints, mode === 'list' && !cutaway)
  const center = home && plan && maplibregl.LngLat.convert(projectPlan(home, plan)())
  const elevation = center && plan ? floorPlacement(plan, level).elevation : 0
  const { width, height } = dimensions(plan?.floors.flatMap((f) => f.rooms) || [])
  const radius = Math.hypot(width, height) / 2
  const interactiveFloor = cutaway && !editing && (mode === 'list' || mode === 'home' || pickIndoor)
  const view = {
    home,
    plan,
    level,
    center,
    elevation,
    radius,
    enterHome,
    interactiveFloor,
    editing,
    mode,
    onLeave,
  }
  const scene = useRef(view)
  scene.current = view
  const handler = useRef(onPick)
  handler.current = onPick
  const [tilted, setTilted] = useState(true)
  const [failed, setFailed] = useState(false)
  const [waiting, setWaiting] = useState(true)
  const [attempt, setAttempt] = useState(0)
  const [locating, setLocating] = useState(false)
  const location = useRef<maplibregl.Marker | null>(null)
  useEffect(() => {
    let m: CityMap
    try {
      m = new maplibregl.Map({
        container: container.current!,
        style,
        transformRequest,
        cancelPendingTileRequestsWhileZooming: false,
        center: spb,
        zoom: 14.5,
        pitch: 36,
        attributionControl: { compact: true },
        canvasContextAttributes: { antialias: true },
        maxPitch: 62,
        centerClampedToGround: false,
        transformCameraUpdate: ({ zoom, center }) => {
          const s = scene.current
          return {
            elevation:
              s.center && zoom > 16.8 ? cameraElevation(zoom, center.distanceTo(s.center), s.elevation) : 0,
          }
        },
        maxZoom: 22.5,
        minZoom: 0,
        dragRotate: true,
        renderWorldCopies: false,
      })
    } catch {
      setFailed(true)
      return
    }
    m.once('style.load', () => {
      trackDetail(m)
      addPOI(m)
    })
    const stopBuildings = animateBuildings(m)
    // Keep mouseup on the map even if a badge moves under a rotating pointer.
    const canvas = m.getCanvas()
    const capture = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') canvas.setPointerCapture(e.pointerId)
    }
    canvas.addEventListener('pointerdown', capture)
    const observer = new ResizeObserver(() => m.resize())
    observer.observe(container.current!)
    m.on('error', (e) => {
      console.warn('Карта:', e.error?.message)
      if ('sourceId' in e && e.sourceId === 'city' && !m.isSourceLoaded('city')) setFailed(true)
    })
    m.on('sourcedata', (e) => {
      if (e.sourceId === 'city' && e.tile && e.tile.state === 'loaded') {
        setFailed(false)
        setWaiting(false)
      }
    })
    m.on('click', (e) => {
      if (!m.getLayer('venues')) return
      const s = scene.current
      if (s.editing) return
      if (s.interactiveFloor) {
        const hit = pickInterior(m, e.point, s)
        if (hit)
          return s.enterHome({
            level: hit.level,
            room: hit.room,
            object: actionFor(hit.part.object) ? hit.object : null,
          })
      }
      if (s.mode === 'home') return s.onLeave()
      const f = m.queryRenderedFeatures(e.point, { layers: ['focus-icon', 'priority', 'venues'] })[0]
      const [lng, lat] = e.lngLat.wrap().toArray()
      let place = f && m.getZoom() > 11.2 ? fromFeature(f) : null
      // MapLibre rounds rendered coordinates to the tile grid. Keep the saved
      // position when tapping a custom venue, including at a distant zoom.
      if (place?.custom)
        place =
          control.current.nearbyPoints?.find((p) => p.id === place!.id && p.scope === place!.scope) || place
      handler.current({ place: place || { lng, lat, preset: 'other', name: 'Точка на карте' } })
    })
    let inside = false
    function updateCutaway() {
      const { center, radius } = scene.current
      const active = !!(
        center &&
        insideFloor(m.getZoom(), inside) &&
        m.getBounds().intersects(maplibregl.LngLatBounds.fromLngLat(center, radius))
      )
      if (active !== inside) {
        inside = active
        setCutaway(active)
      }
      return active
    }
    let wasInside = false
    function updateZoom() {
      m.getContainer().setAttribute('aria-busy', 'false')
      const s = scene.current
      const active = updateCutaway()
      setView({ zoom: m.getZoom() })
      if (!active && s.mode === 'home' && !s.editing && wasInside) s.onLeave()
      wasInside = active
    }
    m.on('movestart', () => m.getContainer().setAttribute('aria-busy', 'true'))
    m.on('move', updateCutaway)
    m.on('moveend', updateZoom)
    m.on('style.load', updateZoom)
    m.on('pitchend', () => {
      const active = m.getPitch() > 5
      for (const id of ['towers', 'homeShell']) {
        if (m.getLayer(id)) m.setLayoutProperty(id, 'visibility', active ? 'visible' : 'none')
      }
      setTilted(active)
    })
    const all = (animate = true) =>
      frame(
        m,
        (control.current.points || []).filter((p) => p.tasks?.length || p.slot).map((p) => p.place),
        animate,
      )
    Object.assign(control.current, {
      all,
      go: (p: Place, zoom = 16) => focus(m, p, zoom),
      center: () => m.getCenter(),
      home: () => focusHome(m),
      refreshHome: updateCutaway,
      nearby: (q: string) => {
        if (!m.getSource('city')) return []
        const found = new Map<string, Place & { d: number }>()
        const term = clean(searchTerm(q))
        if (!term) return []
        function collect(p: Place | null) {
          if (!p) return
          const byCategory = term === 'аптека' && p.preset === 'pharmacy'
          if (
            !byCategory &&
            !clean(p.name + ' ' + (p.address || '')).includes(term) &&
            brand(p.name) !== brand(q)
          )
            return
          const d = m.getCenter().distanceTo(maplibregl.LngLat.convert(coords(p)))
          const key = coordinates(p) + p.name
          if (!found.has(key))
            found.set(key, {
              ...p,
              d,
              info:
                p.address ||
                (d > 999
                  ? (d / 1000).toFixed(1) + ' км от центра карты'
                  : Math.round(d) + ' м от центра карты'),
            })
        }
        for (const p of control.current.nearbyPoints || []) collect(p)
        for (const f of m.querySourceFeatures('city', { sourceLayer: 'poi' })) {
          const name = f.properties['name:ru'] || f.properties.name || ''
          if (term === 'аптека' || clean(name).includes(term) || brand(name) === brand(q))
            collect(fromFeature(f))
        }
        return [...found.values()]
          .sort((a, b) => Number(!!b.custom) - Number(!!a.custom) || a.d - b.d)
          .slice(0, 7)
      },
    })
    const updateArea = () => {
      const center = m.getCenter()
      if (m.getZoom() < 8) return
      onArea(center.lat.toFixed(1) + ',' + center.lng.toFixed(1))
    }
    m.on('moveend', updateArea)

    all(false)
    updateArea()
    setMap(m)
    onReady(m)
    return () => {
      onReady(null)
      observer.disconnect()
      canvas.removeEventListener('pointerdown', capture)
      stopBuildings()
      m.remove()
      setMap(null)
    }
  }, [attempt])
  useEffect(() => {
    if (!map) return
    let stop: Action | undefined, stopLighting: Action | undefined
    const update = () => {
      stopLighting = illuminate(map, sky, cutaway)
      stop = localLighting(map, sky)
    }
    if (map.getLayer('towers')) update()
    else map.once('style.load', update)
    return () => {
      map.off('style.load', update)
      stop?.()
      stopLighting?.()
    }
  }, [map, cutaway, sky.date, sky.effect, sky.theme, sky.altitude, sky.azimuth])
  useEffect(() => {
    if (!map) return
    const layer = priorities(map, favorites, (points) => {
      control.current.nearbyPoints = points
    })
    control.current.selectVenue = layer.select
    return layer.stop
  }, [map, favorites])
  useEffect(() => {
    if (!map) return
    const select = () => control.current.selectVenue?.(venue)
    if (map.getSource('selection')) select()
    else map.once('style.load', select)
    return () => {
      map.off('style.load', select)
    }
  }, [map, favorites, venue?.lng, venue?.lat, venue?.icon])
  useEffect(() => {
    if (!map) return
    let stop: Action | undefined
    const update = () => {
      stop = showBuilding(map, home, plan, level)
    }
    if (map.getSource('buildingSection')) update()
    else map.once('style.load', update)
    return () => {
      map.off('style.load', update)
      stop?.()
    }
  }, [map, center?.lng, center?.lat, width, height, plan?.angle, elevation])
  useEffect(() => {
    if (!map) return
    const update = () => {
      map
        .getSource<maplibregl.GeoJSONSource>('interior')!
        .setData(
          home && plan
            ? interiorFeatures(home, plan, level, editing)
            : { type: 'FeatureCollection', features: [] },
        )
      control.current.refreshHome?.()
      // A manual floor switch can happen while the camera is stationary.
      if (!map.isMoving() && map.getZoom() > 16.8) {
        const height = center
          ? cameraElevation(map.getZoom(), map.getCenter().distanceTo(center), elevation)
          : 0
        if (Math.abs(height - map.getCenterElevation()) > 0.001) map.setCenterElevation(height)
      }
    }
    if (map.getSource<maplibregl.GeoJSONSource>('interior')!) update()
    else map.once('style.load', update)
    return () => {
      map.off('style.load', update)
    }
  }, [map, home?.lng, home?.lat, plan, level, editing])
  control.current.points = points
  const step = cutaway ? Math.log2(1.6) : 1
  function locate() {
    if (!map) return
    setLocating(true)
    function success({ latitude: lat, longitude: lng }: { latitude: number; longitude: number }) {
      setLocating(false)
      location.current?.remove()
      const el = document.createElement('div')
      el.className = 'position'
      location.current = new maplibregl.Marker({ element: el }).setLngLat([lng, lat]).addTo(map!)
      focus(map!, { lat, lng }, 16)
      if (picking) onPick({ place: { lng, lat, name: 'Моё местоположение' } })
    }
    function failure() {
      setLocating(false)
      report('Не удалось определить место. Проверьте доступ к геолокации.')
    }
    const manager = window.Telegram?.WebApp?.LocationManager
    if (manager && window.Telegram!.WebApp.isVersionAtLeast('8.0'))
      manager.init(() => manager.getLocation((p) => (p ? success(p) : failure())))
    else if (navigator.geolocation)
      navigator.geolocation.getCurrentPosition((p) => success(p.coords), failure, { timeout: 10000 })
    else failure()
  }
  return (
    <>
      <div
        className={world ? 'city orbit' : 'city'}
        ref={container}
        data-floor={cutaway ? level : undefined}
      />
      <Atmosphere sky={sky} world={world} />
      {map && interactiveFloor && home && plan && (
        <>
          <IndoorMarkers
            {...{ map, home, plan, level, selection, enterHome, openMission }}
            missions={homeTasks}
          />
          {mode === 'list' && (
            <div className="interiorBar">
              <FloorSwitch plan={plan} level={level || plan.floors[0].level} onLevel={setLevel} />
              <button onClick={() => enterHome({ level: level || plan.floors[0].level })}>
                <Boxes size={17} />
                Комнаты
              </button>
            </div>
          )}
        </>
      )}
      {waiting && !world && !failed && mode === 'list' && (
        <div className="mapLoading" role="status">
          <LoaderCircle className="spin" size={16} />
          Загружаем карту
        </div>
      )}
      {failed && !world && mode === 'list' && (
        <button
          className="mapError"
          onClick={() => {
            setFailed(false)
            setWaiting(true)
            setAttempt(attempt + 1)
          }}
        >
          Карта недоступна · Повторить
        </button>
      )}
      {map && (
        <>
          {visiblePoints.map((p) => (
            <Marker
              key={p.key}
              point={p}
              preview={previews.includes(p.key)}
              map={map}
              onPick={onPick}
              active={p.highlight || p.key === 'cursor'}
            />
          ))}
          <div className="tools">
            {(!picking || pickIndoor) && (
              <button className="recenter" aria-label="Дом" onClick={onHome}>
                <House />
              </button>
            )}
            {!picking && (
              <button
                aria-label={world ? 'Вернуться к городу' : 'Вся планета'}
                onClick={() => {
                  if (world) {
                    map.setPitch(36)
                    control.current.all?.()
                  } else {
                    const span = Math.min(
                      map.getContainer().clientWidth - sidebar(),
                      map.getContainer().clientHeight,
                    )
                    map.easeTo({
                      center: [29, 31],
                      // Move the camera smoothly beside the board without resizing the canvas.
                      padding: { ...noPadding, left: sidebar(), right: mobile() ? 0 : 70 },
                      zoom: Math.max(0, Math.log2(span / 255)),
                      pitch: 0,
                      duration: 1200,
                    })
                  }
                }}
              >
                <Globe2 />
              </button>
            )}
            <button
              className={tilted ? 'on' : ''}
              title="Объёмные здания. Зажмите правую кнопку мыши для поворота и наклона."
              aria-pressed={tilted}
              onClick={() => {
                map.easeTo({ pitch: tilted ? 0 : 46, duration: 470 })
              }}
            >
              3D
            </button>
            <div className="zooms">
              <button aria-label="Приблизить" onClick={() => map.zoomTo(map.getZoom() + step)}>
                <Plus />
              </button>
              <button aria-label="Отдалить" onClick={() => map.zoomTo(map.getZoom() - step)}>
                <Minus />
              </button>
            </div>
            <button aria-label="Все миссии на карте" onClick={() => control.current.all?.()}>
              <Scan />
            </button>
            <button aria-label="Моё местоположение" disabled={locating} onClick={locate}>
              {locating ? <LoaderCircle className="spin" /> : <LocateFixed />}
            </button>
          </div>
        </>
      )}
    </>
  )
}

export function SearchBox({
  control,
  onPlace,
}: {
  control: React.RefObject<MapControls>
  onPlace: (p: Place) => void
}) {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [results, setResults] = useState<Place[]>([])
  const [hint, setHint] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const abort = useRef<AbortController | null>(null)
  function close() {
    abort.current?.abort()
    setQ('')
    setOpen(false)
    setResults([])
    setHint('')
    input.current!.blur()
  }
  async function search(e: React.SyntheticEvent, term = q) {
    e.preventDefault()
    if (!term.trim()) return
    setQ(term)
    input.current!.blur()
    abort.current?.abort()
    const controller = new AbortController()
    abort.current = controller
    setOpen(true)
    const local = control.current.nearby?.(term) || []
    setResults(local)
    setHint('Ищем…')
    const center = control.current.center?.()
    const params = {
      q: searchTerm(term),
      limit: 9,
      lat: (center?.lat ?? spb[1]).toFixed(2),
      lon: (center?.lng ?? spb[0]).toFixed(2),
    }
    try {
      const places = await searchPlaces(params, controller.signal)
      if (params.q === 'Ozon')
        places.sort((a, b) => Number(b.preset === 'parcel') - Number(a.preset === 'parcel'))
      if (controller.signal.aborted) return
      const combined = places.map((p) => ({ ...p, icon: glyph(p) }))
      setResults([
        ...local,
        ...combined.filter(
          (p) =>
            !local.some(
              (q) =>
                brand(p.name) === brand(q.name) && Math.hypot((q.lng - p.lng) * 0.5, q.lat - p.lat) < 0.0003,
            ),
        ),
      ])
      setHint(places.length ? '' : 'Других мест не нашли. Выберите точку на карте.')
    } catch {
      if (!controller.signal.aborted) setHint('Поиск недоступен. Выберите точку на карте.')
    }
  }
  return (
    <div className="searchbox">
      {open && <button aria-label="Скрыть поиск" className="curtain" onClick={close} />}
      <form className="search" role="search" onSubmit={search}>
        <Search size={21} />
        <input
          ref={input}
          placeholder="Найти место"
          aria-label="Поиск мест и адресов"
          value={q}
          type="text"
          enterKeyHint="search"
          maxLength={150}
          onKeyDown={(e) => {
            if (e.key === 'Escape') close()
          }}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            abort.current?.abort()
            setOpen(true)
            setQ(e.target.value)
            setHint('')
            setResults(
              e.target.value.trim().length > 1 ? control.current.nearby?.(e.target.value.trim()) || [] : [],
            )
          }}
        />
        {open && (
          <>
            <Close onClick={close} label="Очистить" />
            {q.trim() && (
              <button aria-label="Найти" className="find">
                <ArrowUpRight size={22} />
              </button>
            )}
          </>
        )}
      </form>
      {open && (
        <div className="results">
          {!q && (
            <div className="searchFilters">
              {['ПВЗ Ozon', 'Wildberries', 'Аптека', 'Кафе', 'Ресторан', 'Парк', 'Аллея', 'Спортзал'].map(
                (term) => (
                  <button key={term} onClick={(e) => search(e, term)}>
                    {term}
                  </button>
                ),
              )}
            </div>
          )}
          {results.map((p, i) => (
            <button
              key={i}
              onClick={() => {
                close()
                onPlace(p)
              }}
            >
              <MapPin size={19} />
              <span>
                {p.name}
                <small>{p.info}</small>
              </span>
            </button>
          ))}
          <small>
            {hint || (q ? 'Нажмите «Найти» для поиска по всему миру' : 'Введите название и нажмите «Найти»')}
          </small>
        </div>
      )}
    </div>
  )
}
