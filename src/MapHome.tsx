import type { Place, Selection, Inside, Box, FloorPlan, Plan, CityMap } from './types.ts'
type XY = { x: number; y: number }
type Scene = { home?: Place; plan?: Plan | null; level?: number }
import { useLayoutEffect, useRef } from 'react'
import maplibregl from 'maplibre-gl'
import { dimensions } from '../server/plan.ts'
import { floorPlacement, projectPlan, insideFloor } from './scenery.ts'
import { floorParts, floorTargets, pickPart } from './interior.ts'
import { WallGuide } from './PlanControls.tsx'

// The city, badges, drag handles and pointer picking use the same camera.
// The three column vectors are one metre right, down and up in floor space.
export function floorProjection(map: CityMap, home: Place, plan: Plan, level: number | undefined) {
  const { elevation } = floorPlacement(plan, level)
  const project = projectPlan(home, plan)
  const mercator = (x: number, y: number) =>
    maplibregl.MercatorCoordinate.fromLngLat(project(x, y), elevation)
  const a = mercator(0, 0),
    b = mercator(1, 0),
    c = mercator(0, 1)
  const local = new DOMMatrix([
    b.x - a.x,
    b.y - a.y,
    0,
    0,
    c.x - a.x,
    c.y - a.y,
    0,
    0,
    0,
    0,
    a.meterInMercatorCoordinateUnits(),
    0,
    a.x,
    a.y,
    a.z,
    1,
  ])
  const { width, height } = map.transform
  const camera = new DOMMatrix(Array.from(map.transform.getProjectionDataForCustomLayer(false).mainMatrix))
  const screen = new DOMMatrix()
    .translate(width / 2, height / 2)
    .scale(width / 2, -height / 2, 1)
    .multiply(camera)
    .multiply(local)
  let inverse: DOMMatrix | undefined
  function ray(x: number, y: number, z: number) {
    inverse ||= screen.inverse()
    const p = inverse.transformPoint({ x, y, z, w: 1 })
    return [p.x / p.w, p.y / p.w, p.z / p.w]
  }
  return {
    screen,
    project({ x, y, z = 0 }: XY & { z?: number }) {
      const p = screen.transformPoint({ x, y, z, w: 1 })
      return { x: p.x / p.w, y: p.y / p.w, w: p.w }
    },
    unproject({ x, y }: XY, z = 0) {
      const a = ray(x, y, 0),
        b = ray(x, y, 1)
      const t = (z - a[2]) / (b[2] - a[2])
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
    },
  }
}

export function pickInterior(map: CityMap, point: XY, { home, plan, level }: Scene, editing = false) {
  if (!home || !plan || !insideFloor(map.getZoom(), true)) return
  const { floor } = floorPlacement(plan, level)
  const { unproject } = floorProjection(map, home, plan, level)
  const hit = pickPart(floorParts(floor, plan.floorHeight, editing), unproject(point), unproject(point, 1))
  if (hit) return { level: floor.level, room: hit.room.id, object: hit.object?.id || null, part: hit }
}

export function homeZoom(map: CityMap, home: Place, plan: Plan, floor: FloorPlan, side = 0) {
  const { width, height } = dimensions(floor.rooms)
  // Leave room for rotation between the two desktop toolbars.
  const diagonal = Math.hypot(width, height)
  const a = ((plan.angle - map.getBearing()) * Math.PI) / 180
  const w = side ? diagonal : width * Math.abs(Math.cos(a)) + height * Math.abs(Math.sin(a))
  const across = Math.max(100, map.getContainer().clientWidth - side)
  const pixelsPerMetre = Math.min((across * 0.77) / w, (map.getContainer().clientHeight * 0.62) / diagonal)
  return Math.max(
    18.6,
    Math.min(
      map.getMaxZoom(),
      Math.log2((pixelsPerMetre * 40075016 * Math.cos((home.lat * Math.PI) / 180)) / 512),
    ),
  )
}

export function indoorPoint(
  home: Place | undefined,
  plan: Plan | null | undefined,
  inside: Inside | null | undefined,
) {
  if (!home || !plan || !inside) return null
  const { floor } = floorPlacement(plan, inside.level)
  const [point] = floorTargets(floor, plan.floorHeight, [], inside, true)
  if (!point) return null
  const [lng, lat] = projectPlan(home, plan)(point.x, point.y)
  return { lng, lat, point, home, plan, floor }
}

// Editing uses the normal map pan, pinch and right-button rotation. Only a
// primary drag starting on a room or object belongs to the layout editor.
export function MapEditor({
  map: instance,
  home,
  plan,
  floor,
  select,
  update,
  guide,
  photo,
}: {
  map: CityMap | null
  home: Place
  plan: Plan
  floor: FloorPlan
  select: (s: Selection) => void
  update: (patch: Partial<Box>, drag: boolean, selection: Selection) => void
  guide: import('./PlanControls.tsx').WallProps | null
  photo: string
}) {
  const overlay = useRef<HTMLDivElement>(null)
  const state = { home, plan, level: floor.level, select, update, guide }
  const current = useRef(state)
  current.current = state
  useLayoutEffect(() => {
    if (!instance) return
    const map = instance
    const canvas = map.getCanvas()
    let drag:
      | (XY & {
          id: number
          u: number
          v: number
          z: number
          maxX: number
          maxY: number
          target: Box
          last?: XY
          selection: Selection
          unproject: ReturnType<typeof floorProjection>['unproject']
        })
      | null = null
    function down(e: PointerEvent) {
      // Hand a two-finger gesture back to the map before it moves any furniture.
      if (!e.isPrimary) return end()
      if (e.button !== 0 || e.ctrlKey || map.isMoving()) return
      const state = current.current
      const { x, y } = canvas.getBoundingClientRect()
      const start = { x: e.clientX - x, y: e.clientY - y }
      const hit = pickInterior(map, start, state, true)
      if (!hit) return
      const { level, room, object, part } = hit
      if (state.guide && state.guide.room.id === room) return
      const target = part.object || part.room
      const selection = { level, room, object }
      const { unproject } = floorProjection(map, state.home, state.plan, level)
      const [u, v] = unproject(start, part.top)
      drag = {
        id: e.pointerId,
        x,
        y,
        u,
        v,
        selection,
        unproject,
        z: part.top,
        target,
        maxX: (object ? part.room.w : 100) - target.w,
        maxY: (object ? part.room.h : 100) - target.h,
      }
      map.dragPan.disable()
      canvas.setPointerCapture(e.pointerId)
      state.select(selection)
    }
    function move(e: PointerEvent) {
      if (!drag || drag.id !== e.pointerId) return
      const { x, y, u, v, unproject, z, target, maxX, maxY, selection } = drag
      const [a, b] = unproject({ x: e.clientX - x, y: e.clientY - y }, z)
      const snap = (n: number, max: number) => Math.max(0, Math.min(max, Math.round(n * 20) / 20))
      const next = { x: snap(target.x + a - u, maxX), y: snap(target.y + b - v, maxY) }
      const prev = drag.last || target
      if (next.x === prev.x && next.y === prev.y) return
      current.current.update(next, !!drag.last, selection)
      drag.last = next
    }
    function end(e?: PointerEvent) {
      if (!drag || (e && drag.id !== e.pointerId)) return
      drag = null
      map.dragPan.enable()
    }
    canvas.addEventListener('pointerdown', down)
    canvas.addEventListener('pointermove', move)
    canvas.addEventListener('lostpointercapture', end)
    return () => {
      end()
      canvas.removeEventListener('pointerdown', down)
      canvas.removeEventListener('pointermove', move)
      canvas.removeEventListener('lostpointercapture', end)
    }
  }, [instance])

  // Attach reference photos and wall handles to the floor plane in perspective.
  useLayoutEffect(() => {
    if (!instance || !overlay.current) return
    const map = instance
    const node = overlay.current
    let inside = false
    function draw() {
      inside = insideFloor(map.getZoom(), inside)
      node.hidden = !inside
      if (node.hidden) return
      const { screen } = floorProjection(map, home, plan, floor.level)
      const transform = screen.translate(0, 0, 0.19).scale(0.01, 0.01, 1)
      node.style.transform = transform.toString()
    }
    draw()
    map.on('move', draw)
    map.on('resize', draw)
    return () => {
      map.off('move', draw)
      map.off('resize', draw)
    }
  }, [instance, home, plan, floor, !!photo, !!guide])
  if (!instance || (!guide && !photo)) return null
  const { width, height } = dimensions(floor.rooms)
  return (
    <div ref={overlay} className="mapGuide" style={{ width: width * 100, height: height * 100 }}>
      {photo && <img alt="" src={photo} />}
      {guide && (
        <svg viewBox={`0 0 ${width} ${height}`} width="100%" height="100%">
          <WallGuide
            {...guide}
            toLocal={() => {
              const { unproject } = floorProjection(instance, home, plan, floor.level)
              const { x, y } = instance.getCanvas().getBoundingClientRect()
              return (e) => unproject({ x: e.clientX - x, y: e.clientY - y }, 0.19)
            }}
          />
        </svg>
      )}
    </div>
  )
}
