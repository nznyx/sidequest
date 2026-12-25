import type { Selection, Furniture, Room, FloorPlan, Part } from './types.ts'
type Projected = Part & { topFace: number[][]; bottomFace: number[][] }
import {
  Armchair,
  createLucideIcon,
  RectangleHorizontal,
  Bath,
  BedDouble,
  Box,
  CookingPot,
  DoorOpen,
  Droplets,
  Flower2,
  Footprints,
  House,
  Refrigerator,
  Monitor,
  Laptop,
  Tv,
  Microwave,
  Trash2,
  Coffee,
  Toilet,
  LampFloor,
  Shirt,
  BookOpen,
  Container,
  BrickWall,
  Sofa,
  Table2,
  WashingMachine,
} from 'lucide-react'
import { types } from './shared.tsx'
import { floorParts, floorTargets, planCamera } from './interior.ts'

const Vacuum = createLucideIcon('Vacuum', [
  ['path', { key: 'foot', d: 'M2 21h12l-2-4H4z' }],
  ['path', { key: 'wand', d: 'm8 17 4-7m0-4 3-4 6 3-2 4z' }],
  ['path', { key: 'bin', d: 'm12 6-2 3 6 3 2-3m-2 3 2 3 3-6' }],
])
const Rack = createLucideIcon('Rack', [
  ['path', { key: 'wings', d: 'm1 5 5 3h12l5-3M5 20 17 8M19 20 7 8M8 4h8' }],
])
const Printer3D = createLucideIcon('Printer3D', [
  ['path', { key: 'frame', d: 'M4 17V3h16v14M4 8h5m6 0h5M2 17h20v4H2z' }],
  ['path', { key: 'head', d: 'M9 6h6v5l-3 3-3-3z' }],
])

const icons: Record<string, typeof House> = {
  bath: Bath,
  bed: BedDouble,
  chair: Armchair,
  stool: Armchair,
  rug: RectangleHorizontal,
  vacuum: Vacuum,
  sink: Droplets,
  stove: CookingPot,
  plant: Flower2,
  cabinet: DoorOpen,
  fridge: Refrigerator,
  sofa: Sofa,
  table: Table2,
  stairs: Footprints,
  washer: WashingMachine,
  printer3d: Printer3D,
  microwave: Microwave,
  computer: Monitor,
  tv: Tv,
  laptop: Laptop,
  coffeeMachine: Coffee,
  kettle: Coffee,
  bin: Trash2,
  toilet: Toilet,
  desk: Table2,
  counter: Table2,
  coffeeTable: Table2,
  vanity: Table2,
  dryer: Rack,
  hamper: Shirt,
  rail: Shirt,
  lamp: LampFloor,
  shelf: BookOpen,
  boxes: Container,
  dresser: DoorOpen,
  radiator: BrickWall,
  tree: Flower2,
  other: Box,
}
const focus = '#ffffff'
const mission = 'var(--home-mission)'
const ink = '#161a25'
const points = (list: number[][]) => list.map(([x, y]) => x.toFixed(4) + ',' + y.toFixed(4)).join(' ')

function shade(color: string, factor: number, selected = false) {
  const n = parseInt(color.slice(1), 16)
  const tint = parseInt(focus.slice(1), 16)
  const channels = [16, 8, 0].map((s) => {
    const value = (n >> s) & 255
    return Math.round((selected ? value * 0.52 + ((tint >> s) & 255) * 0.48 : value) * factor)
  })
  return 'rgb(' + channels.join(',') + ')'
}

// Draw the visible faces of a solid. No textures or cast shadows.
function Solid({ part, highlight }: { part: Projected; highlight: boolean }) {
  const { topFace, bottomFace, base, object, color } = part
  return (
    <g>
      {topFace.map(([x, y], i) => {
        const j = (i + 1) % topFace.length
        const [x2, y2] = topFace[j]
        if (x2 >= x) return null
        const factor = 0.79 + (0.11 * (y - y2)) / Math.hypot(x - x2, y - y2)
        const side =
          base === 0 ? '#44484d' : shade(part.kind === 'wall' ? '#fbfcfd' : color, factor, highlight)
        return (
          <polygon
            key={i}
            points={points([topFace[i], topFace[j], bottomFace[j], bottomFace[i]])}
            fill={side}
            stroke={side}
            strokeWidth=".0035"
          />
        )
      })}
      <polygon
        points={points(topFace)}
        fill={highlight ? (object ? shade(color, 1, true) : '#fbfcfd') : color}
        stroke={highlight && object ? focus : 'none'}
        strokeWidth=".009"
      />
    </g>
  )
}

export function FloorIcon({
  kind,
  category,
  ...props
}: import('lucide-react').LucideProps & { kind?: string; category?: string }) {
  const Icon = kind ? icons[kind] || Box : types[category || '']?.icon || House
  return <Icon {...props} />
}

export function FloorMarker({
  x = 0,
  y = 0,
  kind,
  category,
  selected,
  count = 0,
  size = 24,
}: {
  x?: number
  y?: number
  kind?: string
  category?: string
  selected?: boolean
  count?: number
  size?: number
}) {
  const active = selected || count > 0
  return (
    <g transform={`translate(${x} ${y}) scale(${size / 24})`} aria-hidden="true">
      <g className="floorSymbol">
        <circle
          className="floorDisc"
          r="16"
          fill={count ? mission : ink}
          stroke={active ? ink : focus}
          strokeWidth="1.25"
        />
        {active && (
          <>
            <circle
              r="20"
              fill="none"
              stroke={ink}
              strokeWidth="5"
              strokeDasharray="21.4 10.016"
              transform="rotate(15)"
            />
            <circle
              r="20"
              fill="none"
              stroke={selected ? focus : mission}
              strokeWidth="2.7"
              strokeDasharray="21.4 10.016"
              transform="rotate(15)"
            />
          </>
        )}
        <FloorIcon
          kind={kind}
          category={category}
          x="-11"
          y="-11"
          size={22}
          strokeWidth={2.25}
          color={count ? 'var(--mission-ink)' : focus}
        />
        {count > 1 && (
          <>
            <circle cx="15" cy="-15" r="10" stroke={ink} strokeWidth="2" fill={focus} />
            <text
              x="15"
              y="-11"
              fill={ink}
              fontSize={count > 9 ? 10 : 12}
              fontWeight="bold"
              textAnchor="middle"
            >
              {count}
            </text>
          </>
        )}
      </g>
    </g>
  )
}

// Compare solids only when their projected rectangles meet. A separated
// vertical interval decides stacks, the camera decides side-by-side pieces.
function ordered<T extends ReturnType<typeof bounds>>(input: T[], camera: ReturnType<typeof planCamera>) {
  type Entry = T & { depth: number; behind: Entry[]; visited?: boolean }
  const horizontal = camera.depth(1, 0),
    vertical = camera.depth(0, 1)
  const items = input.map<Entry>((a) => ({
    ...a,
    behind: [],
    depth: camera.depth(a.minX + a.maxX, a.minY + a.maxY) / 2,
  }))
  items.sort((a, b) => a.depth - b.depth || a.base - b.base)
  for (let i = 0; i < items.length; i++) {
    const a = items[i]
    for (let j = i + 1; j < items.length; j++) {
      const b = items[j]
      if (a.right < b.left || b.right < a.left || a.bottom < b.top || b.bottom < a.top) continue
      let first
      if (a.high <= b.base + 1e-6) first = true
      else if (b.high <= a.base + 1e-6) first = false
      else if (a.maxX <= b.minX + 1e-6) first = horizontal > 0
      else if (b.maxX <= a.minX + 1e-6) first = horizontal < 0
      else if (a.maxY <= b.minY + 1e-6) first = vertical > 0
      else if (b.maxY <= a.minY + 1e-6) first = vertical < 0
      else continue
      if (first) b.behind.push(a)
      else a.behind.push(b)
    }
  }
  const sorted: T[] = []
  function visit(item: Entry) {
    if (item.visited) return
    item.visited = true
    item.behind.forEach(visit)
    sorted.push(item)
  }
  items.forEach(visit)
  return sorted
}

function bounds(parts: Projected[]) {
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity,
    base = Infinity,
    high = -Infinity
  for (const p of parts) {
    for (const [x, y] of p.ring) {
      minX = Math.min(minX, x)
      maxX = Math.max(maxX, x)
      minY = Math.min(minY, y)
      maxY = Math.max(maxY, y)
    }
    for (const [x, y] of p.topFace) {
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
    }
    for (const [, y] of p.bottomFace) bottom = Math.max(bottom, y)
    base = Math.min(base, p.base)
    high = Math.max(high, p.top)
  }
  return { left, top, right, bottom, minX, minY, maxX, maxY, base, high }
}

// A static axonometric view for the notification JPEG. The app itself
// always uses the live extruded map, including when editing.
export function Floor({
  floor,
  floorHeight = 3,
  selection,
}: {
  floor: FloorPlan
  floorHeight?: number
  selection: Selection
}) {
  const camera = planCamera()
  const { project } = camera
  const parts = floorParts(floor, floorHeight).map<Projected>((part) => ({
    ...part,
    topFace: part.ring.map(([x, y]) => project(x, y, part.top)),
    bottomFace: part.ring.map(([x, y]) => project(x, y, part.base)),
  }))
  const groups = new Map<object, { room: Room; object?: Furniture; parts: Projected[]; wall: boolean }>()
  for (const part of parts) {
    const { room, object, base } = part
    const key = object || (base === 0 ? room : part)
    if (!groups.has(key)) groups.set(key, { room, object, parts: [], wall: !object && base !== 0 })
    groups.get(key)!.parts.push(part)
  }
  const items = [...groups.values()].map((group) => ({ ...group, ...bounds(group.parts) }))
  for (const group of items) {
    if (group.parts.length > 1)
      group.parts = ordered(
        group.parts.map((part) => ({ ...bounds([part]), part })),
        camera,
      ).map(({ part }) => part)
  }
  const surfaces = items.filter((g) => g.base === 0)
  const furnishings = ordered(
    items.filter((g) => g.base !== 0),
    camera,
  )
  const { left, right, top, bottom } = bounds(parts)
  const span = Math.max(right - left, bottom - top)
  const border = span * 0.085
  const [target] = floorTargets(floor, floorHeight, [], selection, true)
  const [x, y] = target ? project(target.x, target.y, target.z) : [0, 0]
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      aria-label={'Этаж ' + floor.level}
      viewBox={[left - border, top - border, right - left + 2 * border, bottom - top + 2 * border].join(' ')}
    >
      {[...surfaces, ...furnishings].map(({ room, object, wall, parts }, i) => {
        const inRoom = room.id === selection?.room && !wall
        const highlight = inRoom && (!object || object.id === selection?.object)
        return (
          <g key={i}>
            {parts.map((part, n) => (
              <Solid key={n} part={part} highlight={highlight} />
            ))}
            {inRoom && !object && (
              <polygon
                points={points(parts[0].topFace)}
                stroke={focus}
                strokeWidth={span * 0.011}
                fill="none"
              />
            )}
          </g>
        )
      })}
      {target && (
        <FloorMarker
          kind={target.kind}
          x={x}
          y={Math.max(top, y - span * 0.06)}
          selected
          size={span * 0.06}
        />
      )}
    </svg>
  )
}
