import type { CityMap } from './types.ts'
import { placeColors } from '../server/validation.ts'
// Small, high-contrast symbols. The label and its icon share MapLibre's collision handling.
const parcel = 'M5 8l7-4 7 4v8l-7 4-7-4z M5 8l7 4 7-4 M12 12v8 M8 6l7 4'
const icons: Record<string, [string, string, string?]> = {
  parcel: ['#ffb360', parcel],
  ozon: ['#ffffff', parcel, placeColors.blue[1]],
  wb: ['#ffffff', parcel, placeColors.pink[1]],
  park: ['#ffffff', 'M12 4l-5 7h2l-4 5h14l-4-5h2z M12 16v4', '#148355'],
  gift: ['#ff94c7', 'M5 9h14v4H5z M6 13v6h12v-6 M12 9v10 M12 9Q5 9 7 5Q10 3 12 9Q14 3 17 5Q19 9 12 9'],
  sport: ['#91edc2', 'M4 10v4 M7 7v10 M7 12h10 M17 7v10 M20 10v4'],
  coffee: ['#ffac99', 'M6 9h12v6q0 4-4 4h-4q-4 0-4-4z M18 10h1a2.5 2.5 0 0 1 0 5h-1 M9 5v1 M14 5v1'],
  food: ['#ffd488', 'M5 5v4q0 3 3 3t3-3V5 M8 5v14 M18 19V5q-4 3-4 8h4'],
  med: ['#77ead2', 'M12 5v14 M5 12h14'],
  sight: ['#d4b8ff', 'M4 10l8-5 8 5z M7 12v5 M12 12v5 M17 12v5 M5 19h14'],
  store: ['#90c9f9', 'M6 9h12l1 10H5z M9 9V8a3 3 0 0 1 6 0v1'],
}

export function symbolStyle(id: string) {
  const [icon, variant] = id.split(':')
  const [stroke, path, background = '#24213b'] = icons[icon]
  return {
    path,
    stroke: variant ? '#ffffff' : stroke,
    background: variant ? placeColors[variant][1] : background,
  }
}

export function addPOI(map: CityMap) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 48
  const c = canvas.getContext('2d', { willReadFrequently: true })!
  c.scale(2, 2)
  c.lineCap = c.lineJoin = 'round'
  function draw(id: string) {
    const { path, stroke, background } = symbolStyle(id)
    c.clearRect(0, 0, 24, 24)
    c.fillStyle = background
    c.beginPath()
    c.arc(12, 12, 11, 0, 2 * Math.PI)
    c.fill()
    c.lineWidth = 1.35
    c.strokeStyle = stroke
    c.stroke()
    c.lineWidth = 2
    c.stroke(new Path2D(path))
    map.addImage(id, c.getImageData(0, 0, 48, 48), { pixelRatio: 2.5 })
  }
  for (const id of Object.keys(icons)) draw(id)
  map.on('styleimagemissing', ({ id }) => {
    const [icon, variant] = id.split(':')
    if (Object.hasOwn(icons, icon) && Object.hasOwn(placeColors, variant)) draw(id)
  })
}
