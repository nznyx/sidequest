import type { Box, Room } from '../src/types.ts'
type Segment = { start: number[]; end: number[] }
// Coordinates are in metres, with Y pointing down on the plan.
const eps = 1e-7
export const rect = (w: number, h: number) => [
  [0, 0],
  [w, 0],
  [w, h],
  [0, h],
]
export const outline = (room: Box) => room.outline || rect(room.w, room.h)
export const footprint = (room: Box) => outline(room).map(([x, y]) => [room.x + x, room.y + y])
export const length = ([x, y]: number[], [u, v]: number[]) => Math.hypot(u - x, v - y)
export const along = ([x, y]: number[], [u, v]: number[], t: number) => [x + (u - x) * t, y + (v - y) * t]
const next = (ring: number[][], i: number) => ring[(i + 1) % ring.length]
const cross = ([x, y]: number[], [u, v]: number[], [a, b]: number[]) => (u - x) * (b - y) - (v - y) * (a - x)
const opposite = (a: number, b: number) => (a > eps && b < -eps) || (a < -eps && b > eps)
const dot = ([x, y]: number[], [u, v]: number[], [a, b]: number[]) => (u - x) * (a - x) + (v - y) * (b - y)
const onEdge = (a: number[], b: number[], p: number[]) =>
  Math.abs(cross(a, b, p)) < eps && dot(p, a, b) <= eps

export function signedArea(ring: number[][]) {
  return (
    ring.reduce((sum, [x, y], i) => {
      const [u, v] = next(ring, i)
      return sum + x * v - y * u
    }, 0) / 2
  )
}

export function simpleRing(ring: number[][]) {
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i],
      b = next(ring, i)
    if (length(a, b) < 0.02) return false
    for (let j = 0; j < ring.length; j++) {
      if (j === i || j === (i + 1) % ring.length) continue
      const c = ring[j],
        d = next(ring, j)
      if (onEdge(a, b, c)) return false
      if (opposite(cross(a, b, c), cross(a, b, d)) && opposite(cross(c, d, a), cross(c, d, b))) return false
    }
  }
  return Math.abs(signedArea(ring)) > eps
}

// Inside = 1, boundary = 0, outside = -1.
export function side(ring: number[][], p: number[]) {
  const [x, y] = p
  let inside = false
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i],
      b = next(ring, i)
    if (onEdge(a, b, p)) return 0
    if (a[1] > y !== b[1] > y && x < a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1])) inside = !inside
  }
  return inside ? 1 : -1
}

// Split a wall at vertices of the other polygon. This also handles a notch
// whose two tips lie exactly on the same edge of a piece of furniture.
function hasEdgeOnSide(ring: number[][], other: number[][], wanted: number) {
  if (ring.some((p) => side(other, p) === wanted)) return true
  const sameWinding = signedArea(ring) * signedArea(other) > 0
  return ring.some((a, i) => {
    const b = next(ring, i)
    const cuts = [0, 1]
    for (let j = 0; j < other.length; j++) {
      const c = other[j],
        d = next(other, j)
      const u = cross(a, b, c),
        v = cross(a, b, d)
      if (opposite(u, v) && opposite(cross(c, d, a), cross(c, d, b))) return true
      if (onEdge(a, b, c)) cuts.push(dot(a, b, c) / dot(a, b, b))
      if (wanted === 1 && Math.abs(u) < eps && Math.abs(v) < eps) {
        const s = dot(a, b, c),
          t = dot(a, b, d)
        // Coincident edges overlap only if both interiors lie on the same side.
        if (Math.min(s, t) < dot(a, b, b) - eps && Math.max(s, t) > eps && t > s === sameWinding) return true
      }
    }
    cuts.sort((x, y) => x - y)
    return cuts.some(
      (t, j) => j && t - cuts[j - 1] > eps && side(other, along(a, b, (t + cuts[j - 1]) / 2)) === wanted,
    )
  })
}

export function roomsOverlap(a: Box, b: Box) {
  if (a.x + a.w <= b.x + eps || b.x + b.w <= a.x + eps || a.y + a.h <= b.y + eps || b.y + b.h <= a.y + eps)
    return false
  if (!a.outline && !b.outline) return true
  const left = footprint(a),
    right = footprint(b)
  return hasEdgeOnSide(left, right, 1) || hasEdgeOnSide(right, left, 1)
}

export function fitsRoom(room: Box, obj: Box) {
  if (obj.x < 0 || obj.y < 0 || obj.x + obj.w > room.w + eps || obj.y + obj.h > room.h + eps) return false
  return !room.outline || !hasEdgeOnSide(footprint(obj), room.outline, -1)
}

export function roomCenter(room: Box) {
  const ring = outline(room)
  const center = [room.w / 2, room.h / 2]
  if (side(ring, center) === 1) return center
  // A concave room's bounding-box centre can be in another room.
  const ys = ring.map((p) => p[1]).sort((a, b) => a - b)
  let best = 0,
    point = center
  for (let j = 1; j < ys.length; j++) {
    const dy = ys[j] - ys[j - 1]
    if (dy < eps) continue
    const y = ys[j] - dy / 2,
      xs: number[] = []
    ring.forEach((a, i) => {
      const b = next(ring, i)
      if (a[1] > y !== b[1] > y) xs.push(along(a, b, (y - a[1]) / (b[1] - a[1]))[0])
    })
    xs.sort((a, b) => a - b)
    for (let i = 1; i < xs.length; i += 2) {
      const size = (xs[i] - xs[i - 1]) * dy
      if (size > best) {
        best = size
        point = [(xs[i] + xs[i - 1]) / 2, y]
      }
    }
  }
  return point
}

export function openings(rooms: Room[]) {
  return rooms.flatMap((room) => {
    const ring = footprint(room)
    return (room.openings || []).map((opening) => {
      const { edge, offset, width } = opening
      const a = ring[edge],
        b = next(ring, edge),
        n = length(a, b) || 1
      return { ...opening, room, start: along(a, b, offset / n), end: along(a, b, (offset + width) / n) }
    })
  })
}

// Return distances along a wall, including cut-outs owned by a neighbouring room.
export function cutsOnWall(a: number[], b: number[], holes: Segment[]) {
  const n = length(a, b)
  const cuts = []
  for (const { start, end } of holes) {
    if (Math.abs(cross(a, b, start)) > eps || Math.abs(cross(a, b, end)) > eps) continue
    const u = dot(a, b, start) / n,
      v = dot(a, b, end) / n
    const left = Math.max(0, Math.min(u, v)),
      right = Math.min(n, Math.max(u, v))
    if (right - left > eps) cuts.push([left, right])
  }
  return cuts.sort((a, b) => a[0] - b[0])
}
