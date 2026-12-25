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
