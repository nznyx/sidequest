import type { Selection, Mission, HomeMission, Room, FloorPlan, Part } from './types.ts'
import { actionFor } from '../server/plan.ts'

import {
  along,
  cutsOnWall,
  footprint,
  length,
  openings,
  roomCenter,
  side,
  signedArea,
} from '../server/geometry.ts'
import { isDecor, model, modelHeight } from './furniture.ts'

const slab = 0.18

// Scale is relative to fitting the floor in the map viewport.
const appliances = new Set<string | undefined>(['vacuum', 'dryer', 'washer', 'tv', 'coffeeMachine'])
export function showTarget(
  { target, kind, selected, tasks }: ReturnType<typeof floorTargets>[number],
  scale: number,
  room: string | undefined,
) {
  if (selected || tasks.length) return true
  if (room) return room === target.room
  return scale >= (appliances.has(kind) ? 1.3 : 2.1)
}

export function floorTargets(
  floor: FloorPlan,
  height: number,
  missions: Mission[],
  selection: Selection | null | undefined,
  tasksOnly = false,
) {
  const targets = []
  const jobs = missions.filter((m): m is HomeMission => m.inside?.level === floor.level)
  for (const room of floor.rooms) {
    const [cx, cy] = roomCenter(room)
    const inRoom = selection?.room === room.id
    for (const object of [null, ...room.objects]) {
      const key = object?.id || null
      const selected = inRoom && (selection.object || null) === key
      const tasks = jobs.filter((m) => m.inside.room === room.id && (m.inside.object || null) === key)
      if (!selected && !tasks.length && (tasksOnly || !actionFor(object))) continue
      const z = object ? (object.z || 0) + modelHeight(object, height) : 0
      targets.push({
        target: { level: floor.level, room: room.id, object: key },
        name: object?.name || room.name,
        kind: object?.type,
        x: room.x + (object ? object.x + object.w / 2 : cx),
        y: room.y + (object ? object.y + object.h / 2 : cy),
        z: slab + (object?.type === 'stairs' ? z * 0.55 : z),
        selected,
        tasks,
      })
    }
  }
  return targets.sort(
    (a, b) =>
      Number(!!a.selected) - Number(!!b.selected) ||
      a.tasks.length - b.tasks.length ||
      Number(a.kind === 'vacuum') - Number(b.kind === 'vacuum') ||
      Number(appliances.has(a.kind)) - Number(appliances.has(b.kind)),
  )
}

// The camera ray crosses the floor at p, and the plane one metre higher at q.
// For a tilted view a visible edge can be in front of another object's top.
export function pickPart(parts: Part[], p: number[], q: number[]) {
  const dx = q[0] - p[0],
    dy = q[1] - p[1]
  let nearest = null,
    height = -Infinity
  for (const part of parts) {
    const { ring, top, base } = part
    if (top < height) continue
    if (side(ring, [p[0] + dx * top, p[1] + dy * top]) >= 0) {
      nearest = part
      height = top
      continue
    }
    for (let i = 0; i < ring.length; i++) {
      const [x, y] = ring[i],
        [u, v] = ring[(i + 1) % ring.length]
      const det = dx * (v - y) - dy * (u - x)
      if (Math.abs(det) < 1e-10) continue
      const z = ((x - p[0]) * (v - y) - (y - p[1]) * (u - x)) / det
      const t = ((x - p[0]) * dy - (y - p[1]) * dx) / det
      if (z >= base && z <= top && t >= 0 && t <= 1 && z > height) {
        nearest = part
        height = z
      }
    }
  }
  return nearest
}

// The map and notification images share the same solids.
export function floorParts(floor: FloorPlan, floorHeight: number, editing = false) {
  const parts: Part[] = []
  const holes = openings(floor.rooms)
  const occupied: { start: number[]; end: number[] }[] = [...holes]
  function beam(
    room: Room,
    a: number[],
    b: number[],
    width: number,
    low: number,
    high: number,
    color: string,
    kind: string,
  ) {
    const n = length(a, b)
    if (n < 1e-6) return
    const dx = (((b[0] - a[0]) / n) * width) / 2,
      dy = (((b[1] - a[1]) / n) * width) / 2
    const ring = [
      [a[0] + dy, a[1] - dx],
      [b[0] + dy, b[1] - dx],
      [b[0] - dy, b[1] + dx],
      [a[0] - dy, a[1] + dx],
    ]
    parts.push({ room, ring, base: slab + low, top: slab + high, color, kind })
  }
  for (const room of floor.rooms) {
    const ring = footprint(room)
    parts.push({
      room,
      ring: signedArea(ring) > 0 ? ring : [...ring].reverse(),
      base: 0,
      top: slab,
      color: '#e1e3e5',
      kind: 'floor',
    })
    ring.forEach((start, i) => {
      const end = ring[(i + 1) % ring.length],
        n = length(start, end)
      if (n < 1e-6) return
      // A shared edge may be split differently in the two rooms. Draw each
      // remaining interval only once, regardless of which side owns the opening.
      let from = 0
      for (const [left, right] of [...cutsOnWall(start, end, occupied), [n, n]]) {
        if (left > from + 1e-6) {
          const a = along(start, end, from === 0 ? -0.049 / n : from / n)
          const b = along(start, end, left === n ? 1 + 0.049 / n : left / n)
          beam(room, a, b, 0.1, 0, 0.44, '#41454c', 'wall')
        }
        from = Math.max(from, right)
      }
      occupied.push({ start, end })
    })
    for (const object of room.objects) {
      if (editing || !isDecor(object)) model(object, room, floorHeight, slab, parts)
    }
  }
  for (const hole of holes) {
    const { room, start, end, type, width } = hole
    const at = (t: number) => along(start, end, t)
    if (type === 'window') {
      beam(room, start, end, 0.14, 0, 0.18, '#f6f7f8', 'sill')
      beam(room, start, end, 0.064, 0.18, 0.43, '#a0a4aa', 'window')
      for (const t of [0, 0.5, 1])
        beam(room, at(t - 0.018 / width), at(t + 0.018 / width), 0.09, 0.18, 0.45, '#f6f7f8', 'frame')
    } else if (type === 'railing') {
      for (const t of [0, 0.5, 1])
        beam(room, at(t - 0.016 / width), at(t + 0.016 / width), 0.038, 0, 0.34, '#747982', 'post')
      beam(room, start, end, 0.05, 0.34, 0.385, '#565a60', 'rail')
    }
  }
  return parts
}

// The static notification framing is independent of the current map bearing.
export function planCamera() {
  const angle = (24 * Math.PI) / 180
  const pitch = (40 * Math.PI) / 180
  const c = Math.cos(angle),
    s = Math.sin(angle)
  const depth = (x: number, y: number) => s * x + c * y
  const project = (x: number, y: number, z = 0) => [
    c * x - s * y,
    depth(x, y) * Math.cos(pitch) - z * Math.sin(pitch),
  ]
  return { project, depth }
}
