import type { Box, Furniture, Opening, Room } from './types.ts'
type UpdateRoom = (patch: Partial<Room>, drag?: boolean) => void
type Unproject = (event: React.PointerEvent) => number[]
export interface WallProps {
  room: Room
  edge: number
  setEdge: (edge: number) => void
  update: UpdateRoom
}
import React, { useRef, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { along, footprint, length, simpleRing } from '../server/geometry.ts'

export function Numeric({
  label,
  value,
  onChange,
  min,
  max,
  step = 0.1,
}: {
  label: string
  value: number
  onChange: (value: number) => void
  min: number
  max: number
  step?: number
}) {
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <label>
      {label}
      <input
        type="number"
        step={step}
        min={min}
        max={max}
        inputMode={min < 0 ? undefined : 'decimal'}
        value={draft ?? value}
        onChange={(e) => {
          const v = e.target.value
          setDraft(v)
          if (v !== '' && +v >= min && +v <= max && (step !== 1 || Number.isInteger(+v))) onChange(Number(v))
        }}
        onBlur={() => setDraft(null)}
      />
    </label>
  )
}

const precision = (n: number) => Number(n.toFixed(6))
const edgeLength = (ring: number[][], i: number) => length(ring[i], ring[(i + 1) % ring.length])
const kinds: Record<string, string> = { passage: 'Проход', window: 'Окно', railing: 'Перила' }

export function rotate(item: Room | Furniture, isObject: boolean): Partial<Room & Furniture> {
  const size = { w: item.h, h: item.w }
  if (isObject || !('objects' in item))
    return { ...size, rotation: ((('rotation' in item && item.rotation) || 0) + 90) % 360 }
  return {
    ...size,
    ...(item.outline && { outline: item.outline.map(([x, y]) => [precision(item.h - y), x]) }),
    ...(!item.outline &&
      item.openings && { openings: item.openings.map((h) => ({ ...h, edge: (h.edge + 1) % 4 })) }),
    objects: item.objects.map((o) => ({
      ...o,
      ...rotate(o, true),
      x: precision(item.h - o.y - o.h),
      y: o.x,
    })),
  }
}

export function resize(item: Box, key: keyof Pick<Box, 'x' | 'y' | 'w' | 'h'>, value: number) {
  const patch: Partial<Box> = { [key]: value }
  if (!item.outline || !['w', 'h'].includes(key)) return patch
  const axis = key === 'w' ? 0 : 1
  patch.outline = item.outline.map((p) =>
    p.map((v, i) => (i === axis ? (v === item[key] ? value : precision((v * value) / item[key])) : v)),
  )
  return patch
}

// Rebase a moved corner without moving the other walls or their furniture.
function reshape(room: Room, ring: number[][], holes: Opening[] | undefined, update: UpdateRoom) {
  if (!simpleRing(ring)) return
  const xs = ring.map((p) => p[0]),
    ys = ring.map((p) => p[1])
  const x = Math.min(...xs),
    y = Math.min(...ys)
  const w = precision(Math.max(...xs) - x),
    h = precision(Math.max(...ys) - y)
  if (w < 0.5 || h < 0.5) return
  update({
    x: precision(x),
    y: precision(y),
    w,
    h,
    outline: ring.map(([u, v]) => [precision(u - x), precision(v - y)]),
    openings: holes,
    objects: room.objects.map((o) => ({
      ...o,
      x: precision(o.x + room.x - x),
      y: precision(o.y + room.y - y),
    })),
  })
}

function moveCorner(room: Room, i: number, point: number[], update: UpdateRoom) {
  const ring = footprint(room)
  ring[i] = point
  reshape(room, ring, room.openings, update)
}

export function WallGuide({
  room,
  edge,
  setEdge,
  update,
  toLocal,
}: WallProps & { toLocal: () => Unproject }) {
  const drag = useRef<{ id: number; unproject: Unproject; moved?: boolean } | null>(null)
  const ring = footprint(room)
  return (
    <g data-wall="" pointerEvents="all" strokeLinecap="round">
      {ring.map(([x, y], i) => {
        const [u, v] = ring[(i + 1) % ring.length]
        return (
          <line
            key={i}
            x1={x}
            y1={y}
            x2={u}
            y2={v}
            stroke={edge === i ? '#fb558e' : 'transparent'}
            strokeWidth={edge === i ? '.075' : '.17'}
            cursor="pointer"
            onPointerDown={(e) => {
              if (e.button === 0) setEdge(i)
            }}
          />
        )
      })}
      {ring.map(([x, y], i) => (
        <circle
          key={i}
          cx={x}
          cy={y}
          r={i === edge ? '.105' : '.08'}
          stroke="#202637"
          strokeWidth=".025"
          fill={i === edge ? '#fb558e' : '#f9fcff'}
          cursor="move"
          onPointerDown={(e) => {
            if (e.button !== 0) return
            setEdge(i)
            e.currentTarget.setPointerCapture(e.pointerId)
            drag.current = { unproject: toLocal(), id: e.pointerId }
          }}
          onPointerMove={(e) => {
            const d = drag.current
            if (!d || d.id !== e.pointerId) return
            const [a, b] = d.unproject(e)
            const snap = (n: number) => Math.min(100, Math.max(0, Math.round(n * 20) / 20))
            const point = [snap(a), snap(b)]
            if (point[0] === x && point[1] === y) return
            moveCorner(room, i, point, (patch) => {
              update(patch, !!d.moved)
              d.moved = true
            })
          }}
          onLostPointerCapture={() => (drag.current = null)}
        />
      ))}
    </g>
  )
}

export function WallEditor({ room, edge, setEdge, update }: WallProps) {
  const ring = footprint(room),
    holes = room.openings || []
  const [x, y] = ring[edge],
    end = ring[(edge + 1) % ring.length],
    size = edgeLength(ring, edge)
  const here = holes.filter((h) => h.edge === edge).sort((a, b) => a.offset - b.offset)
  const adjacent = here.length || holes.some((h) => (h.edge + 1) % ring.length === edge)
  const [type, setType] = useState('passage')
  function split() {
    const next = edge + 1
    ring.splice(next, 0, along(ring[edge], end, 0.5))
    reshape(
      room,
      ring,
      holes.map((h) => (h.edge > edge ? { ...h, edge: h.edge + 1 } : h)),
      update,
    )
    setEdge(next)
  }
  function removeCorner() {
    ring.splice(edge, 1)
    reshape(
      room,
      ring,
      holes.map((h) => (h.edge > edge ? { ...h, edge: h.edge - 1 } : h)),
      update,
    )
    setEdge(Math.max(0, edge - 1))
  }
  // Start a new opening in the largest remaining interval of the wall.
  const [offset, space] = [...here, { offset: size }].reduce(
    ([start, gap], h, i) => {
      const from = i ? here[i - 1].offset + here[i - 1].width : 0
      return h.offset - from > gap ? [from, h.offset - from] : [start, gap]
    },
    [0, 0],
  )
  function insert() {
    const width = Math.min(
      space,
      ({ passage: 0.85, window: 1.4, railing: space } as Record<string, number>)[type],
    )
    update({
      openings: [
        ...holes,
        { type, edge, offset: precision(offset + (space - width) / 2), width: precision(width) },
      ],
    })
  }
  return (
    <>
      <label>
        Стена
        <select value={edge} onChange={(e) => setEdge(Number(e.target.value))}>
          {ring.map((_, i) => (
            <option key={i} value={i}>
              {i + 1} · {edgeLength(ring, i).toFixed(2)} м
            </option>
          ))}
        </select>
      </label>
      <small>
        Перетащите угол на плане или задайте его координаты от верхнего левого угла этажа. От розовой точки
        отсчитывается отступ проёма.
      </small>
      <div className="numbers" key={edge}>
        <Numeric
          label="Угол X, м"
          value={precision(x)}
          min={0}
          max={100}
          onChange={(v) => moveCorner(room, edge, [v, y], update)}
        />
        <Numeric
          label="Угол Y, м"
          value={precision(y)}
          min={0}
          max={100}
          onChange={(v) => moveCorner(room, edge, [x, v], update)}
        />
      </div>
      <div className="planButtons">
        <button disabled={!!here.length || ring.length >= 48 || size < 0.04} onClick={split}>
          Добавить угол
        </button>
        <button disabled={!!adjacent || ring.length <= 3} onClick={removeCorner}>
          Убрать угол
        </button>
      </div>
      <div className="planButtons">
        <select aria-label="Тип проёма" value={type} onChange={(e) => setType(e.target.value)}>
          {Object.entries(kinds).map(([v, name]) => (
            <option key={v} value={v}>
              {name}
            </option>
          ))}
        </select>
        <button disabled={space < 0.1 || holes.length >= 32} onClick={insert}>
          <Plus />
          Проём
        </button>
      </div>
      <small>
        На общей стене добавьте проём только в одной комнате. Чтобы разделить стену, сначала уберите с неё
        проёмы.
      </small>
      {holes.map((hole, i) => {
        if (hole.edge !== edge) return null
        const edit = (patch: Partial<Opening>) =>
          update({ openings: holes.map((h) => (h === hole ? { ...h, ...patch } : h)) })
        return (
          <div key={edge + '-' + i} className="opening">
            <div className="planButtons">
              <strong>{kinds[hole.type]}</strong>
              <button
                className="danger"
                onClick={() => update({ openings: holes.filter((h) => h !== hole) })}
              >
                <Trash2 />
                Убрать проём
              </button>
            </div>
            <div className="numbers">
              <Numeric
                label="Отступ, м"
                value={hole.offset}
                min={0}
                max={size}
                onChange={(offset) => edit({ offset })}
              />
              <Numeric
                label="Ширина проёма, м"
                value={hole.width}
                min={0.1}
                max={size + 1e-6}
                onChange={(width) => edit({ width })}
              />
            </div>
          </div>
        )
      })}
    </>
  )
}
