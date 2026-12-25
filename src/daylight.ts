import type { Forecast } from './types.ts'
import SunCalc from 'suncalc'

export function daylight(now: number, weather: Forecast | null) {
  const [rise, set] = [weather?.daily?.sunrise?.[0], weather?.daily?.sunset?.[0]]
  if (rise != null && set != null && Number.isFinite(rise) && Number.isFinite(set) && rise < set) {
    const sec = now / 1000
    if (sec >= rise - 900 && sec < Math.min(rise + 2700, (rise + set) / 2)) return 'sunrise'
    if (sec >= Math.max(set - 2700, (rise + set) / 2) && sec <= set + 900) return 'sunset'
    if (sec > rise && sec < set) return 'day'
    if (sec > rise - 3600 && sec < set + 3600) return 'dusk'
    return 'night'
  }
  if (weather?.current?.is_day != null) return weather.current.is_day ? 'day' : 'night'
  const h = new Date(now).getHours()
  if (h < 6 || h >= 20) return 'night'
  if (h < 7 || h >= 19) return 'dusk'
  if (h < 8) return 'sunrise'
  if (h >= 18) return 'sunset'
  return 'day'
}
export function localClock(ms: number, offset: number) {
  return new Date(ms + offset * 1000).toISOString().slice(11, 16)
}
export function lighting(
  now: number,
  weather: Forecast | null,
  area: string | null,
  mode: string,
  clock: string,
) {
  const [lat, lng] = (area || '59.9,30.3').split(',').map(Number)
  const offset = weather?.utc_offset_seconds ?? -new Date(now).getTimezoneOffset() * 60
  const start = Math.floor((now + offset * 1000) / 86400000) * 86400000 - offset * 1000
  const noon = start + 12 * 3600000
  const times = SunCalc.getTimes(new Date(noon), lat, lng)
  const rise = weather?.daily?.sunrise?.[0] || +times.sunrise / 1000
  const set = weather?.daily?.sunset?.[0] || +times.sunset / 1000
  const time = clock ? start + (Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3))) * 60000 : now
  const preset: Record<string, number> = {
    sunrise: rise * 1000 + 1200000,
    sunset: set * 1000 - 1200000,
    day: +times.solarNoon,
    dusk: set * 1000 + 2100000,
    night: start + 23 * 3600000,
  }
  const date = Number.isFinite(preset[mode]) ? preset[mode] : time
  const position = SunCalc.getPosition(new Date(date), lat, lng)
  const theme =
    mode !== 'auto'
      ? mode
      : rise != null && set != null && Number.isFinite(rise) && Number.isFinite(set) && rise < set
        ? daylight(date, { daily: { sunrise: [rise], sunset: [set] } })
        : position.altitude > 0
          ? 'day'
          : 'night'
  // Manual daytime presets must still work during polar night.
  const altitude =
    mode === 'day'
      ? Math.max(0.09, position.altitude)
      : ['sunset', 'sunrise'].includes(mode)
        ? Math.max(0.045, position.altitude)
        : position.altitude
  return { theme, offset, date, rise, set, altitude, azimuth: position.azimuth }
}
export function weatherType(code: number | undefined) {
  if (code == null || code === 0) return 'clear'
  if (code <= 2) return 'clouds'
  if (code === 3) return 'overcast'
  if (code === 45 || code === 48) return 'fog'
  if (code >= 95) return 'storm'
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow'
  if (code >= 51 && code <= 57) return 'drizzle'
  return 'rain'
}
