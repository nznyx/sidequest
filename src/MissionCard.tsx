import type { Action, Place, CityMap } from './types.ts'
import { warmCity } from './tiles.ts'
import { insideFloor } from './scenery.ts'
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import maplibregl from 'maplibre-gl'
import { TypeIcon } from './shared.tsx'
import { FloorIcon } from './Floor.tsx'
import { homeZoom, floorProjection } from './MapHome.tsx'

const small = () => matchMedia('(max-width:760px)').matches

export function MapCard({
  map: instance,
  place: anchor,
  kind,
  back,
  children,
  docked = false,
  type,
  offset = 38,
}: {
  map: CityMap | null
  place?: Place | NonNullable<ReturnType<typeof import('./MapHome.tsx').indoorPoint>> | null
  kind: string
  back: Action
  children: React.ReactNode
  docked?: boolean
  type?: string
  offset?: number
}) {
  const map = instance
  const place = anchor
  const panel = useRef<HTMLDivElement>(null)
  const close = useRef(back)
  close.current = back
  const [mobile, setMobile] = useState(small)
  const editor = kind === 'create'
  const detail = kind === 'detail'
  const indoor = !!place && 'point' in place
  const anchored = !!map && !!place && (indoor || !(editor && (docked || mobile)))
  useEffect(() => {
    const mq = matchMedia('(max-width:760px)')
    const update = () => setMobile(mq.matches)
    mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }, [])
  useLayoutEffect(() => {
    if (!anchored || !instance || !anchor) return
    const map = instance
    const place = anchor
    const indoor = 'point' in place
    const node = panel.current!
    const target: [number, number] = [place.lng, place.lat]
    const canvas = map.getContainer()
    // Leave the actual position visible beside the panel, or above it on a phone.
    const dx = editor ? (mobile ? 0 : 56) : detail && !mobile ? 70 : 0
    const dy = detail ? (mobile ? 56 : 0) : editor ? 0 : -offset
    let lastSize: string,
      frame: number,
      inside = false
    const size = () =>
      [canvas.clientWidth, canvas.clientHeight, node.offsetHeight, node.offsetWidth].join('/')
    function position() {
      const { x, y } = indoor
        ? floorProjection(map, place.home, place.plan, place.floor.level).project(place.point)
        : map.project(target)
      if (indoor && editor && !mobile) {
        // Panning a floor should never drag the submit or close buttons offscreen.
        const margin = node.offsetHeight / 2 + 8
        node.style.left = Math.max(8, Math.min(x + dx, canvas.clientWidth - node.offsetWidth - 8)) + 'px'
        node.style.top = Math.max(margin, Math.min(y, canvas.clientHeight - margin)) + 'px'
      } else if (!(mobile && editor)) {
        node.style.left = x + dx + 'px'
        node.style.top = y + dy + 'px'
      }
      const rect = node.getBoundingClientRect()
      if (detail || indoor) {
        node.style.setProperty('--pin-x', x - rect.left + 'px')
        node.style.setProperty('--pin-y', y - rect.top + 'px')
      }
      inside = insideFloor(map.getZoom(), inside)
      const fits =
        (indoor ? inside : map.getZoom() >= 14) &&
        rect.top >= -1 &&
        rect.left >= -1 &&
        rect.right <= canvas.clientWidth + 1 &&
        rect.bottom <= canvas.clientHeight + 1
      if (!editor) node.style.visibility = fits ? 'visible' : 'hidden'
      return fits
    }
    function focus(initial = false) {
      lastSize = size()
      const offsetX = dx ? -(node.offsetWidth + dx - (detail ? 28 : 0)) / 2 : 0
      const offsetY = detail
        ? mobile
          ? -(node.offsetHeight + dy - 28) / 2
          : 0
        : editor
          ? mobile
            ? -node.offsetHeight / 2
            : 0
          : (node.offsetHeight + offset) / 2 + 14
      const start = map.getZoom()
      const far = initial && detail && (start < 10 || !map.getBounds().contains(target))
      const zoom = indoor
        ? Math.min(
            map.getMaxZoom(),
            Math.max(
              start,
              homeZoom(map, place.home, place.plan, place.floor, mobile ? 0 : node.offsetWidth) + 0.4,
            ),
          )
        : Math.max(place.custom ? 18.5 : 16, far ? Math.min(start, 17) : start)
      const pitch = indoor && (far || start < 18.4) ? 36 : map.getPitch()
      // MapLibre centres on the floor, but the marker sits on the model.
      const lift = indoor
        ? place.point.z *
          maplibregl.MercatorCoordinate.fromLngLat(target).meterInMercatorCoordinateUnits() *
          map.transform.tileSize *
          2 ** zoom *
          Math.sin((pitch * Math.PI) / 180)
        : 0
      if (initial) warmCity(map, target)
      const camera: maplibregl.FlyToOptions = {
        center: target,
        zoom,
        pitch,
        padding: { left: 0, right: 0, top: 0, bottom: 0 },
        offset: [offsetX, offsetY + lift],
        duration: initial && detail ? (far ? 1400 : 780) : 320,
      }
      // In reduced-motion mode flyTo jumps to the centre and drops the offset.
      if (far && !matchMedia('(prefers-reduced-motion: reduce)').matches) map.flyTo(camera)
      else map.easeTo(camera)
      position()
    }
    function end() {
      if (map.isMoving()) return
      const fits = position()
      if (lastSize !== size()) return resize()
      if (fits) node.classList.add('arrived')
      else if (editor && !indoor) focus()
      else if (editor) return
      else close.current()
    }
    function resize() {
      if (lastSize === size()) return
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (map.isMoving()) return
        if (!position() || !node.classList.contains('arrived')) focus()
        else lastSize = size()
      })
    }
    map.stop()
    // Opening a mission removes the bottom sheet. Start at the old visual
    // centre and animate the extra space together with the camera offset.
    const extra = canvas.clientHeight - map.transform.height
    const padding = map.getPadding()
    map.resize()
    if (mobile && (detail || indoor) && extra > 0)
      map.setPadding({ ...padding, bottom: (padding.bottom ?? 0) + extra })
    map.on('move', position)
    map.on('moveend', end)
    focus(true)
    const observer = new ResizeObserver(resize)
    observer.observe(node)
    observer.observe(canvas)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      map.off('move', position)
      map.off('moveend', end)
      node.classList.remove('arrived')
      node.style.removeProperty('left')
      node.style.removeProperty('top')
      node.style.removeProperty('visibility')
    }
  }, [
    map,
    anchored,
    kind,
    place?.lat,
    place?.lng,
    !indoor && place?.custom,
    indoor && place.floor.level,
    indoor && place.point.z,
    offset,
    mobile,
  ])
  return (
    <div
      ref={panel}
      className={
        'missionCard card-' + kind + (anchored ? ' attached' : '') + (editor && docked ? ' docked' : '')
      }
    >
      {anchored && (detail || indoor) && (
        <span className={'missionTarget ' + (indoor ? 'home' : type)} aria-hidden="true">
          {indoor ? (
            <FloorIcon kind={place.point.kind} category={type} size={25} />
          ) : (
            <TypeIcon type={type || 'other'} size={25} />
          )}
        </span>
      )}
      <aside
        className="panel"
        aria-label={editor ? 'Редактор миссии' : kind === 'place' ? 'Место на карте' : 'Карточка миссии'}
      >
        {children}
      </aside>
    </div>
  )
}
