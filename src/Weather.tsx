import type { Forecast, Sky } from './types.ts'
import { useEffect, useState, useRef } from 'react'
import {
  CloudFog,
  Cloud,
  CloudDrizzle,
  CloudLightning,
  CloudRain,
  CloudSun,
  Moon,
  Snowflake,
  Sun,
  Sunset,
  Sunrise,
  Clock,
} from 'lucide-react'
import { lighting, localClock, weatherType } from './daylight.ts'

const options: Record<string, [string, typeof Moon]> = {
  auto: ['Авто', Clock],
  sunrise: ['Восход', Sunrise],
  day: ['День', Sun],
  sunset: ['Закат', Sunset],
  dusk: ['Сумерки', Sunset],
  night: ['Ночь', Moon],
}
const key = 'sidequest:lighting'

const conditions: Record<string, [string, typeof Moon]> = {
  auto: ['По прогнозу', Clock],
  clear: ['Ясно', Sun],
  clouds: ['Переменная облачность', CloudSun],
  overcast: ['Пасмурно', Cloud],
  fog: ['Туман', CloudFog],
  drizzle: ['Морось', CloudDrizzle],
  rain: ['Дождь', CloudRain],
  snow: ['Снег', Snowflake],
  storm: ['Гроза', CloudLightning],
}
const automatic = { mode: 'auto', weather: 'auto', clock: '' }
function readSettings(): typeof automatic {
  try {
    const old = localStorage.getItem(key)
    if (!old) return automatic
    if (Object.hasOwn(options, old)) return { ...automatic, mode: old }
    const data = JSON.parse(old)
    if (
      Object.hasOwn(options, data?.mode) &&
      Object.hasOwn(conditions, data?.weather) &&
      /^(([01]\d|2[0-3]):[0-5]\d)?$/.test(data.clock)
    )
      return data
  } catch {}
  return automatic
}
export function useWeather(area: string | null) {
  const [settings, setSettings] = useState(readSettings)
  const [weather, setWeather] = useState<Forecast | null>(null)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 60000)
    return () => clearInterval(tick)
  }, [])
  useEffect(() => {
    if (!area) return
    const [latitude, longitude] = area.split(',')
    const controller = new AbortController()
    async function refresh() {
      try {
        const params = new URLSearchParams({
          latitude,
          longitude,
          current: 'temperature_2m,weather_code,is_day',
          daily: 'sunrise,sunset',
          timezone: 'auto',
          timeformat: 'unixtime',
          forecast_days: '1',
        })
        const r = await fetch('https://api.open-meteo.com/v1/forecast?' + params, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(9000)]),
          referrerPolicy: 'no-referrer',
        })
        const data = await r.json()
        if (!r.ok || !Number.isFinite(data.current?.temperature_2m)) throw Error()
        if (!controller.signal.aborted) setWeather(data)
      } catch {
        if (!controller.signal.aborted) setWeather(null)
      }
    }
    const timer = setTimeout(refresh, 850)
    const interval = setInterval(refresh, 15 * 60 * 1000)
    return () => {
      clearTimeout(timer)
      clearInterval(interval)
      controller.abort()
    }
  }, [area])
  const light = lighting(now, weather, area, settings.mode, settings.clock)
  const effect = settings.weather === 'auto' ? weatherType(weather?.current?.weather_code) : settings.weather
  function select(changes: Partial<typeof automatic>) {
    const next = { ...settings, ...changes }
    setSettings(next)
    try {
      localStorage.setItem(key, JSON.stringify(next))
    } catch {}
  }
  return { ...light, weather, settings, select, effect, overcast: !['clear', 'clouds'].includes(effect) }
}
export function Weather({ weather, settings, select, effect, theme, date, offset, rise, set }: Sky) {
  const [open, setOpen] = useState(false)
  const [description, Icon] = effect === 'clear' && theme === 'night' ? ['Ясно', Moon] : conditions[effect]
  const current = weather?.current
  const temp = current ? Math.round(current.temperature_2m) + '°' : null
  const debug = !!settings.clock || settings.mode !== 'auto' || settings.weather !== 'auto'
  useEffect(() => {
    function close(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false)
    }
    if (open) window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [open])
  return (
    <div className={'weather ' + theme}>
      {open && <button className="curtain" aria-label="Скрыть погоду" onClick={() => setOpen(false)} />}
      <button
        className={'sky' + (debug ? ' simulated' : '')}
        aria-label="Погода и время суток"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon size={20} />
        {temp || localClock(date, offset)}
      </button>
      {current && !open && (
        <a className="weatherSource" target="_blank" rel="noreferrer" href="https://open-meteo.com/">
          Open-Meteo
        </a>
      )}
      {open && (
        <div className="skyMenu">
          <h3>
            <Icon size={20} />
            {!current && settings.weather === 'auto' ? 'Освещение карты' : description}
            {temp && ' · ' + temp + 'C'}
          </h3>
          <small>
            {localClock(date, offset)} · {options[theme][0]}
            {debug ? ' · Отладка' : !current ? ' · Без прогноза' : ''}
          </small>
          {rise && set && rise < set ? (
            <div className="sunTimes">
              <span>
                <Sunrise size={18} />
                Восход {localClock(rise * 1000, offset)}
              </span>
              <span>
                <Sunset size={18} />
                Закат {localClock(set * 1000, offset)}
              </span>
            </div>
          ) : null}
          <h4>Отладка</h4>
          <div className="skyModes">
            {Object.entries(options).map(([id, [label, Symbol]]) => (
              <button
                key={id}
                aria-pressed={settings.mode === id && !settings.clock}
                onClick={() => select({ mode: id, clock: '' })}
              >
                <Symbol size={19} />
                {label}
              </button>
            ))}
          </div>
          <div className="skyField">
            <label>
              Время на карте
              <input
                type="time"
                aria-label="Время на карте"
                value={settings.clock || localClock(date, offset)}
                onChange={(e) => select({ mode: 'auto', clock: e.target.value })}
              />
            </label>
            <label>
              Погода
              <select value={settings.weather} onChange={(e) => select({ weather: e.target.value })}>
                {Object.entries(conditions).map(([value, [label]]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <button className="secondary" disabled={!debug} onClick={() => select(automatic)}>
            Вернуть реальное время и погоду
          </button>
          {current ? (
            <small className="forecastCredit">
              Данные{' '}
              <a target="_blank" rel="noreferrer" href="https://open-meteo.com/">
                Open-Meteo
              </a>{' '}
              ·{' '}
              <a target="_blank" rel="noreferrer" href="https://creativecommons.org/licenses/by/4.0/">
                CC BY 4.0
              </a>{' '}
              · Температура округлена.
            </small>
          ) : (
            <small>Солнце рассчитывается по координатам. Для часов используется время устройства.</small>
          )}
        </div>
      )}
    </div>
  )
}

// A small, transparent weather canvas keeps text and interactive controls crisp.
export function Atmosphere({ sky, world }: { sky: Sky; world: boolean }) {
  const node = useRef<HTMLCanvasElement>(null)
  const { effect, theme } = sky
  useEffect(() => {
    const canvas = node.current!
    const ctx = canvas.getContext('2d')!
    const staticFrame = matchMedia('(prefers-reduced-motion: reduce)').matches
    const wet = ['drizzle', 'rain', 'storm'].includes(effect)
    const snow = effect === 'snow'
    const fog = effect === 'fog'
    const clouds = ['clouds', 'overcast', 'storm'].includes(effect)
    let w: number,
      h: number,
      frame: number,
      last = 0
    const particles = Array.from({ length: 360 }, (_, i) => ({
      x: (i * 0.618034) % 1,
      y: (i * 0.27316) % 1,
      z: 0.35 + ((i * 0.773) % 1) * 0.65,
    }))
    function draw(time: number) {
      if (world) return
      if (!staticFrame && effect !== 'clear') frame = requestAnimationFrame(draw)
      if (time && time - last < (wet || snow ? 36 : 78)) return
      last = time
      const t = time / 1000
      ctx.clearRect(0, 0, w, h)
      if (clouds || fog) {
        const dark = theme === 'night' || theme === 'dusk'
        for (let i = 0; i < 9; i++) {
          const { x, y, z } = particles[i]
          const cx = (((x + t * (fog ? 0.017 : 0.008)) % 1) * 2 - 0.5) * w
          const cy = (y + (fog ? Math.sin(t * 0.09 + i) * 0.12 : 0)) * h
          const r = Math.max(w, h) * z * 0.85
          const color = fog
            ? dark
              ? '156,180,224'
              : '249,251,255'
            : effect === 'storm'
              ? '41,29,79'
              : dark
                ? '132,137,191'
                : '92,97,153'
          const radial = ctx.createRadialGradient(cx, cy, 0, cx, cy, r)
          radial.addColorStop(
            0,
            'rgba(' + color + ',' + (fog ? 0.32 : effect === 'clouds' ? 0.058 : 0.105) + ')',
          )
          radial.addColorStop(1, 'rgba(' + color + ',0)')
          ctx.fillStyle = radial
          ctx.fillRect(0, 0, w, h)
        }
      }
      if (wet || snow) {
        const count = Math.min(
          360,
          Math.round(((w * h) / 3600 + 55) * (effect === 'drizzle' ? 0.5 : effect === 'storm' ? 1.5 : 1)),
        )
        for (let i = 0; i < count; i++) {
          const { x, y, z } = particles[i]
          const speed = snow ? 56 : effect === 'drizzle' ? 315 : effect === 'storm' ? 1080 : 690
          const length = t * speed * z
          const px =
            ((((x * (w + 80) + (snow ? Math.sin(t * 0.8 + i) * 21 : -length * 0.24)) % (w + 80)) + (w + 80)) %
              (w + 80)) -
            40
          const py = ((y * (h + 62) + length) % (h + 62)) - 31
          ctx.beginPath()
          if (snow) {
            ctx.fillStyle = 'rgba(255,255,255,' + (0.34 + z * 0.55) + ')'
            ctx.arc(px, py, 2.7 * z, 0, Math.PI * 2)
            ctx.fill()
          } else {
            ctx.strokeStyle = 'rgba(204,230,255,' + (0.12 + z * 0.36) + ')'
            ctx.lineWidth = 0.55 + z * 0.85
            const len = speed * 0.022 * z
            ctx.moveTo(px, py)
            ctx.lineTo(px - len * 0.24, py + len)
            ctx.stroke()
          }
        }
        if (effect === 'storm' && !staticFrame) {
          const flash = Math.max(0, 1 - Math.abs((t % 10) - 7) * 3)
          ctx.fillStyle = 'rgba(226,209,255,' + flash * 0.17 + ')'
          ctx.fillRect(0, 0, w, h)
        }
      }
    }
    function resize() {
      cancelAnimationFrame(frame)
      const scale = Math.min(1.5, devicePixelRatio)
      w = canvas.clientWidth
      h = canvas.clientHeight
      canvas.width = w * scale
      canvas.height = h * scale
      ctx.setTransform(scale, 0, 0, scale, 0, 0)
      draw(0)
    }
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)
    resize()
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [effect, theme, world])
  return <canvas aria-hidden="true" className={'atmosphere ' + (world ? 'space' : effect)} ref={node} />
}
