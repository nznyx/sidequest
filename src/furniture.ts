import type { Furniture, Room, Part } from './types.ts'
import { furniture } from '../server/plan.ts'

// Five neutral tones keep the silhouettes legible on a small floor plan.
const white = '#f6f7f8'
const light = '#c9ccd0'
const mid = '#a0a4aa'
const steel = '#747982'
const ink = '#373b43'
const decor = new Set(['rug', 'plant', 'tree', 'lamp', 'boxes', 'radiator', 'rail'])

export const isDecor = (object: Furniture) => decor.has(object.type)

const circle = Array.from({ length: 16 }, (_, i) => [
  0.5 + 0.5 * Math.cos((i * Math.PI) / 8),
  0.5 + 0.5 * Math.sin((i * Math.PI) / 8),
])
const square = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
]
const soft = [
  [0.08, 0],
  [0.92, 0],
  [1, 0.12],
  [1, 0.88],
  [0.92, 1],
  [0.08, 1],
  [0, 0.88],
  [0, 0.12],
]

// Keep tall furniture below the cut plane. A stacked object starts at z metres.
export const modelHeight = (obj: Furniture, storey: number) =>
  Math.min(
    furniture[obj.type][3],
    1.16,
    (storey - 0.18 - (obj.z || 0)) / (obj.type === 'chair' ? 1.73 : 1.01),
  )

// Local unit box, facing the positive Y axis. Every solid belongs to one target.
export function model(obj: Furniture, room: Room, storey: number, slab: number, parts: Part[]) {
  const scale = modelHeight(obj, storey)
  const base = slab + (obj.z || 0)
  const { type, rotation } = obj
  function point(u: number, v: number) {
    if (rotation === 90) [u, v] = [1 - v, u]
    if (rotation === 180) [u, v] = [1 - u, 1 - v]
    if (rotation === 270) [u, v] = [v, 1 - u]
    return [room.x + obj.x + u * obj.w, room.y + obj.y + v * obj.h]
  }
  function block(
    x: number,
    y: number,
    w: number,
    d: number,
    lo: number,
    hi: number,
    color: string,
    shape = square,
  ) {
    const ring = shape.map(([u, v]) => point(x + u * w, y + v * d))
    parts.push({ room, object: obj, ring, base: base + lo * scale, top: base + hi * scale, color })
  }
  const body = (tone = light, top = 1, shape?: number[][]) => block(0, 0, 1, 1, 0, top, tone, shape)
  const legs = (top: number) => {
    for (const x of [0.06, 0.87]) for (const y of [0.08, 0.83]) block(x, y, 0.07, 0.09, 0, top, mid)
  }
  switch (type) {
    case 'vacuum':
      // Cordless upright: wide floor head, swivel, wand, bin and loop handle.
      block(0, 0.48, 1, 0.52, 0, 0.07, ink, soft)
      block(0.06, 0.76, 0.88, 0.18, 0.07, 0.08, mid)
      block(0.35, 0.31, 0.3, 0.38, 0.025, 0.14, steel, soft)
      block(0.435, 0.355, 0.13, 0.15, 0.14, 0.64, steel, circle)
      block(0.28, 0.2, 0.44, 0.47, 0.64, 0.8, mid, circle)
      block(0.23, 0.15, 0.54, 0.57, 0.8, 0.88, ink, circle)
      for (const y of [0, 0.49]) block(0.42, y, 0.16, 0.16, 0.86, 0.97, ink)
      block(0.37, 0, 0.26, 0.65, 0.965, 1, steel, soft)
      block(0.32, 0, 0.36, 0.36, 0.83, 0.88, ink)
      break
    case 'dryer':
      // Two feet, tubular uprights and an open drying rack.
      for (const x of [0.2, 0.77]) {
        block(x, 0.03, 0.03, 0.94, 0, 0.05, steel)
        for (const y of [0.03, 0.89]) block(x, y, 0.03, 0.08, 0.05, 0.95, steel)
      }
      for (const x of [0, 0.97]) block(x, 0, 0.03, 1, 0.94, 1, steel)
      for (const y of [0, 0.92]) block(0.03, y, 0.94, 0.08, 0.95, 1, steel)
      for (const y of [0.25, 0.48, 0.71]) block(0.03, y, 0.94, 0.04, 0.96, 1, steel)
      break
    case 'tv':
      for (const x of [0.12, 0.81]) block(x, 0.1, 0.07, 0.8, 0, 0.1, steel)
      block(0, 0.35, 1, 0.23, 0.1, 1, ink)
      block(0.022, 0.58, 0.956, 0.02, 0.15, 0.96, steel)
      break
    case 'computer':
      block(0.34, 0.06, 0.32, 0.37, 0, 0.05, steel, soft)
      block(0.45, 0.15, 0.1, 0.1, 0.05, 0.3, steel)
      block(0, 0.2, 1, 0.1, 0.23, 1, ink)
      block(0.035, 0.3, 0.93, 0.02, 0.31, 0.95, steel)
      block(0.09, 0.61, 0.66, 0.3, 0, 0.07, white, soft)
      block(0.82, 0.64, 0.12, 0.22, 0, 0.1, steel, circle)
      break
    case 'laptop':
      body(mid, 0.08, soft)
      block(0.08, 0.18, 0.84, 0.46, 0.08, 0.09, ink)
      block(0, 0, 1, 0.08, 0.08, 1, ink)
      block(0.04, 0.08, 0.92, 0.02, 0.15, 0.93, steel)
      break
    case 'printer3d':
      body(ink, 0.15, soft)
      block(0.15, 0.16, 0.7, 0.7, 0.15, 0.21, mid)
      for (const x of [0.035, 0.875]) block(x, 0.43, 0.09, 0.13, 0.15, 0.91, ink)
      block(0.035, 0.42, 0.93, 0.15, 0.91, 1, ink)
      block(0.125, 0.47, 0.75, 0.06, 0.59, 0.65, steel)
      block(0.33, 0.4, 0.24, 0.23, 0.48, 0.71, ink)
      block(0.4, 0.51, 0.1, 0.09, 0.39, 0.48, mid)
      break
    case 'washer':
      block(0, 0, 1, 0.93, 0, 1, white)
      block(0, 0.93, 1, 0.03, 0.81, 1, light)
      block(0.1, 0.96, 0.3, 0.03, 0.86, 0.94, steel)
      block(0.63, 0.96, 0.26, 0.03, 0.85, 0.95, ink)
      // Horizontal chords approximate a round front door in MapLibre extrusions.
      for (let i = -7; i <= 7; i++) {
        const radius = 0.365 * Math.sqrt(1 - (i / 7.5) ** 2)
        const z = 0.16 + (i + 7) * 0.035
        block(0.5 - radius, 0.93, radius * 2, 0.05, z, z + 0.035, steel)
        if (Math.abs(i) < 6) {
          const glass = 0.29 * Math.sqrt(1 - (i / 5.5) ** 2)
          block(0.5 - glass, 0.98, 2 * glass, 0.02, z, z + 0.035, ink)
        }
      }
      break
    case 'sink':
      body(light, 0.8)
      block(0.1, 0.18, 0.8, 0.72, 0.8, 0.81, steel, soft)
      block(0.17, 0.25, 0.66, 0.57, 0.81, 0.82, mid, soft)
      block(0.46, 0.05, 0.08, 0.11, 0.8, 0.96, ink)
      block(0.46, 0.05, 0.08, 0.38, 0.96, 1, ink)
      block(0.46, 0.33, 0.08, 0.1, 0.91, 0.96, ink)
      break
    case 'bin':
      body(mid, 0.9, circle)
      block(0, 0, 1, 1, 0.9, 1, steel, circle)
      block(0.35, 0.84, 0.3, 0.16, 0, 0.07, ink)
      break
    case 'bath':
      body(white, 0.96, soft)
      block(0.1, 0.06, 0.8, 0.88, 0.96, 1, light, soft)
      break
    case 'toilet':
      block(0.04, 0.02, 0.92, 0.25, 0, 1, white)
      block(0, 0.18, 1, 0.82, 0, 0.64, white, circle)
      block(0.19, 0.31, 0.62, 0.56, 0.64, 0.66, light, circle)
      break
    case 'stove':
      body(light, 0.98)
      for (const x of [0.13, 0.58])
        for (const y of [0.1, 0.55]) block(x, y, 0.29, 0.29, 0.98, 1, steel, circle)
      break
    case 'microwave':
      block(0, 0, 1, 0.94, 0, 1, mid)
      block(0.05, 0.94, 0.67, 0.06, 0.12, 0.88, ink)
      break
    case 'fridge':
      body(light, 0.33)
      block(0, 0, 1, 1, 0.35, 1, white)
      block(0, 0, 1, 0.96, 0.33, 0.35, steel)
      break
    case 'kettle':
      body(mid, 0.86, circle)
      block(0.2, 0.2, 0.6, 0.6, 0.86, 1, steel, circle)
      break
    case 'coffeeMachine':
      // Recessed front, dispensing head and a cup on the drip tray.
      body(ink, 0.09, soft)
      block(0, 0, 1, 0.53, 0.09, 0.72, steel, soft)
      block(0.06, 0.53, 0.88, 0.44, 0.09, 0.12, mid, soft)
      block(0, 0, 1, 0.78, 0.72, 0.98, ink, soft)
      block(0.12, 0.08, 0.76, 0.42, 0.98, 1, steel, soft)
      block(0.29, 0.6, 0.42, 0.25, 0.6, 0.72, mid, soft)
      block(0.44, 0.69, 0.12, 0.1, 0.52, 0.6, ink, circle)
      block(0.32, 0.6, 0.36, 0.29, 0.12, 0.36, white, circle)
      block(0.36, 0.63, 0.28, 0.23, 0.36, 0.37, ink, circle)
      block(0.66, 0.71, 0.13, 0.07, 0.2, 0.31, white, soft)
      break
    case 'stairs':
      for (let i = 0; i < 9; i++) block(0, i / 9, 1, 1 / 9, 0, (9 - i) / 9, i % 2 ? mid : light)
      break
    case 'bed':
      body(mid, 0.54)
      block(0.02, 0.02, 0.96, 0.96, 0.54, 0.8, white)
      block(0.02, 0.27, 0.96, 0.71, 0.8, 0.88, light)
      for (const x of [0.07, 0.54]) block(x, 0.06, 0.39, 0.16, 0.8, 1, light, soft)
      break
    case 'sofa':
      body(mid, 0.53, soft)
      block(0, 0, 1, 0.22, 0.53, 1, mid)
      for (const x of [0, 0.88]) block(x, 0.22, 0.12, 0.78, 0.53, 0.86, mid)
      block(0.12, 0.22, 0.76, 0.78, 0.53, 0.62, light)
      break
    case 'desk':
    case 'table':
      legs(0.9)
      block(0, 0, 1, 1, 0.9, 1, light)
      break
    case 'chair':
      legs(0.86)
      block(0, 0, 1, 1, 0.86, 1, mid, soft)
      block(0.04, 0, 0.92, 0.13, 1, 1.7, mid)
      break
    case 'coffeeTable':
    case 'stool':
      block(0.33, 0.33, 0.34, 0.34, 0, 0.88, steel)
      block(0, 0, 1, 1, 0.88, 1, light, circle)
      break
    case 'shelf':
      for (const x of [0, 0.92]) block(x, 0, 0.08, 1, 0, 1, mid)
      for (const z of [0, 0.46, 0.92]) block(0.08, 0, 0.84, 1, z, z + 0.08, light)
      break
    case 'vanity':
      block(0, 0, 1, 1, 0, 0.62, light)
      block(0.08, 0, 0.84, 0.08, 0.62, 1, mid)
      break
    case 'cabinet':
      body(mid, 0.95)
      for (const x of [0, 0.51]) block(x, 0, 0.49, 1, 0.95, 1, light)
      break
    case 'counter':
    case 'dresser':
      body(mid, 0.91)
      block(0, 0, 1, 1, 0.91, 1, light)
      break
    case 'hamper':
      body(mid, 1, soft)
      break
    case 'tree':
    case 'plant':
      block(0.25, 0.25, 0.5, 0.5, 0, 0.47, steel, circle)
      block(0, 0, 1, 1, 0.47, 1, mid, circle)
      break
    case 'lamp':
      block(0.42, 0.42, 0.16, 0.16, 0, 0.8, steel)
      block(0, 0, 1, 1, 0.8, 1, light, circle)
      break
    case 'rail':
      for (const x of [0.08, 0.88]) block(x, 0.45, 0.04, 0.1, 0, 0.94, steel)
      block(0, 0.45, 1, 0.1, 0.94, 1, steel)
      break
    case 'radiator':
    case 'boxes':
    case 'rug':
    case 'other':
      body()
  }
}
