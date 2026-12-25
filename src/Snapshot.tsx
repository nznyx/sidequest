import type { Action, Place, Task, Mission, Plan, Sky, CityMap } from './types.ts'
import { transformRequest } from './tiles.ts'
import React, { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { createPortal } from 'react-dom'
import maplibregl from 'maplibre-gl'
import { Camera, Clock3, Download, LoaderCircle } from 'lucide-react'
import { style, illuminate } from './mapStyle.ts'
import { localLighting } from './scenery.ts'
import { addPOI } from './poi.ts'
import { deadlineText } from '../server/notification.ts'
import { Close, TypeIcon, missionIcon, HeartMark, coverIndex } from './shared.tsx'
import { Floor } from './Floor.tsx'

const size = 720
const snapshotZoom = 16.8
const snapshotPitch = 50

async function drawMap(ctx: CanvasRenderingContext2D, place: Place, sky: Sky) {
  const el = document.createElement('div')
  el.style.cssText = 'position:fixed;left:-2000px;top:0;width:480px;height:480px;pointer-events:none;'
  el.setAttribute('aria-hidden', 'true')
  document.body.append(el)
  let map!: CityMap, stop: Action | undefined, timer: number | undefined
  try {
    map = new maplibregl.Map({
      container: el,
      style,
      transformRequest,
      center: [place.lng, place.lat],
      zoom: snapshotZoom,
      pitch: snapshotPitch,
      bearing: -17,
      attributionControl: false,
      interactive: false,
      pixelRatio: 1.5,
      fadeDuration: 0,
      canvasContextAttributes: { preserveDrawingBuffer: true, antialias: true },
    })
    await new Promise<void>((resolve, reject) => {
      timer = window.setTimeout(() => reject(Error('Карта не успела загрузиться.')), 10500)
      let tiled = false
      map.on('sourcedata', (e) => {
        if (e.sourceId === 'city' && e.tile?.state === 'loaded') tiled = true
      })
      map.once('style.load', () => {
        addPOI(map)
        illuminate(map, sky)
      })
      map.once('load', () => {
        stop = localLighting(map, sky)
        map.once('idle', () => {
          if (tiled) resolve()
          else reject(Error('Нет данных карты.'))
        })
        map.triggerRepaint()
      })
    })
    ctx.drawImage(map.getCanvas(), 0, 0, size, size)
  } finally {
    clearTimeout(timer)
    stop?.()
    map?.remove()
    el.remove()
  }
}
async function loadImage(src: string) {
  const img = new Image()
  img.src = src
  await img.decode()
  return img
}
async function rasterSVG(component: React.ReactElement, width: number, height: number, color = '#1c172b') {
  const rootNode = document.createElement('div')
  const root = createRoot(rootNode)
  flushSync(() => root.render(component))
  const svg = rootNode.querySelector('svg')!
  svg.setAttribute('width', String(width))
  svg.setAttribute('height', String(height))
  svg.setAttribute('color', color)
  const source = new XMLSerializer().serializeToString(svg)
  root.unmount()
  return loadImage('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(source))
}

function line(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, max: number) {
  let s = String(text)
  while (s.length > 1 && ctx.measureText(s).width > max) s = s.slice(0, -1)
  ctx.fillText(s === text ? s : s.trimEnd() + '…', x, y)
}
function round(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill: string,
) {
  ctx.fillStyle = fill
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, r)
  ctx.fill()
}
export async function makeSnapshot(m: Task, sky: Sky, plan: Plan | null | undefined, timeZone: string) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d', { alpha: false })!
  ctx.fillStyle = '#252933'
  ctx.fillRect(0, 0, size, size)
  if (m.place) await drawMap(ctx, m.place, sky)
  else if (m.inside) {
    const floor = plan?.floors.find((f) => f.level === m.inside!.level)
    if (!floor) throw Error('План этажа недоступен.')
    const img = await rasterSVG(
      <Floor floor={floor} selection={m.inside} floorHeight={plan!.floorHeight} />,
      676,
      425,
    )
    ctx.drawImage(img, 22, 94)
  } else if (coverIndex(m.type) < 0) {
    const workout = m.type === 'workout'
    const gradient = ctx.createLinearGradient(0, 0, size, 532)
    gradient.addColorStop(0, workout ? '#144761' : '#65374f')
    gradient.addColorStop(1, '#1b192e')
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, size, 532)
    const accent = workout ? '#85e8ff' : '#ffb1cf'
    const symbol = await rasterSVG(<TypeIcon type={m.type} size={230} />, 230, 230, accent)
    ctx.drawImage(symbol, 245, 180)
  } else {
    const img = await loadImage('/covers.webp')
    const idx = coverIndex(m.type),
      h = img.height / 4
    ctx.drawImage(
      img,
      ((idx % 2) * img.width) / 2 + img.width / 4 - h / 2,
      Math.floor(idx / 2) * h,
      h,
      h,
      0,
      0,
      size,
      size,
    )
  }
  await document.fonts.ready
  const ink = '#141722'
  const pink = '#ff83ae'
  const white = '#fffaff'
  const type = missionIcon(m)
  const markWidth = m.warmth === 1 ? 56 : 74
  const [icon, heart, clock] = await Promise.all([
    rasterSVG(<TypeIcon type={type} size={48} />, 48, 48, m.place ? ink : pink),
    rasterSVG(<HeartMark value={m.warmth} />, markWidth, 39, pink),
    rasterSVG(<Clock3 />, 31, 31, white),
  ])
  const when = deadlineText(m, timeZone)
  ctx.font = '700 28px "Onest Variable", sans-serif'
  const width = Math.min(544, Math.ceil(ctx.measureText(when).width) + 82)
  round(ctx, 22, 22, width, 64, 13, ink)
  ctx.drawImage(clock, 40, 38)
  ctx.fillStyle = white
  ctx.fillText(when, 85, 64, width - 78)
  round(ctx, 658 - markWidth, 22, markWidth + 40, 64, 13, ink)
  ctx.drawImage(heart, 678 - markWidth, 34)
  if (m.place) {
    ctx.beginPath()
    ctx.arc(360, 308, 48, 0, 2 * Math.PI)
    ctx.fillStyle = pink
    ctx.fill()
    ctx.strokeStyle = ink
    ctx.lineWidth = 7
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(360, 308, 55, 0, 2 * Math.PI)
    ctx.strokeStyle = white
    ctx.lineWidth = 3
    ctx.stroke()
    ctx.drawImage(icon, 336, 284)
    round(ctx, 353, 365, 14, 6, 3, ink)
  }
  ctx.fillStyle = ink
  ctx.fillRect(0, 532, size, size - 532)
  ctx.fillStyle = pink
  ctx.fillRect(0, 532, size, 4)
  const left = m.place ? 30 : 96
  if (!m.place) ctx.drawImage(icon, 29, 567)
  ctx.fillStyle = white
  ctx.font = '600 40px "Oswald", sans-serif'
  const maxWidth = size - left - 40
  if (ctx.measureText(m.title).width > maxWidth) ctx.font = '600 32px "Oswald", sans-serif'
  line(ctx, m.title, left, 606, maxWidth)
  ctx.font = '600 27px "Onest Variable", sans-serif'
  ctx.fillStyle = m.inside ? '#74eed5' : '#ffc3d5'
  const where = m.inside
    ? m.inside!.level + ' этаж · ' + m.inside.label
    : m.place?.address && m.title.toLowerCase().includes(m.place.name.toLowerCase())
      ? m.place.address
      : m.place?.name || 'Без места'
  line(ctx, where, left, 652, maxWidth)
  if (m.place) {
    ctx.font = '16px "Onest Variable", sans-serif'
    ctx.fillStyle = '#ccc6e7'
    ctx.fillText('OpenFreeMap · © OpenMapTiles · © OpenStreetMap contributors', 30, 698)
  }
  return canvas.toDataURL('image/jpeg', 0.9).split(',')[1]
}

export function Preview({
  mission,
  sky,
  plan,
  timeZone,
  bot,
}: {
  mission: Mission
  sky: Sky
  plan?: Plan | null
  timeZone: string
  bot: boolean
}) {
  const label = bot ? 'Снимок для Telegram' : 'Снимок миссии'
  const [image, setImage] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (image) dialog.current!.showModal()
  }, [image])
  async function show() {
    setError('')
    setLoading(true)
    try {
      setImage('data:image/jpeg;base64,' + (await makeSnapshot(mission, sky, plan, timeZone)))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }
  return (
    <>
      <button className="previewButton" aria-label={label} title={label} disabled={loading} onClick={show}>
        {loading ? <LoaderCircle className="spin" size={17} /> : <Camera size={18} />}
      </button>
      {error && <small role="alert">{error}</small>}
      {image &&
        createPortal(
          <dialog className="snapshot" ref={dialog} onClose={() => setImage(null)}>
            <img src={image} alt={label} />
            <Close onClick={() => dialog.current!.close()} />
            <a href={image} download="sidequest.jpg">
              <Download size={18} />
              Скачать снимок
            </a>
          </dialog>,
          document.body,
        )}
    </>
  )
}
