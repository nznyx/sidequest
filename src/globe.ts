import { tiles } from './tiles.ts'
import SunCalc from 'suncalc'

const degrees = 180 / Math.PI
const size = 256

// At (0°, 0°) the local east, north and zenith axes are the globe's X, Y, Z.
// SunCalc measures azimuth westwards from south, including solar declination.
type Sun = ReturnType<typeof sunVector>
export function sunVector(time: number) {
  const { altitude, azimuth } = SunCalc.getPosition(new Date(time), 0, 0)
  const horizontal = Math.cos(altitude)
  return {
    east: -horizontal * Math.sin(azimuth),
    north: -horizontal * Math.cos(azimuth),
    greenwich: Math.sin(altitude),
  }
}

// MapLibre's atmosphere shader takes the negative Cartesian map light.
export function globeLight({ east, north, greenwich }: Sun) {
  return [1, (Math.atan2(east, -north) * degrees + 360) % 360, Math.acos(-greenwich) * degrees]
}

export function nightFraction(sinAltitude: number) {
  // Start below the horizon so bilinear filtering cannot light up the day side.
  const t = Math.max(0, Math.min(1, (-sinAltitude - 0.018) / 0.14))
  return t * t * (3 - 2 * t)
}

// Dot the surface normal with the Sun. Keep longitude trig outside the inner loop.
export function tileSunlight({ east, north, greenwich }: Sun, z: number, x: number, y: number) {
  const span = (2 * Math.PI) / 2 ** z
  const equator = new Float64Array(size)
  for (let i = 0; i < size; i++) {
    const lng = (x + (i + 0.5) / size) * span - Math.PI
    equator[i] = east * Math.sin(lng) + greenwich * Math.cos(lng)
  }
  const altitude = new Float32Array(size * size)
  let day = false,
    night = false
  for (let j = 0; j < size; j++) {
    const mercator = Math.PI - (y + (j + 0.5) / size) * span
    const vertical = north * Math.tanh(mercator)
    const horizontal = 1 / Math.cosh(mercator)
    for (let i = 0; i < size; i++) {
      const index = j * size + i
      altitude[index] = vertical + horizontal * equator[i]
      if (!day || !night) {
        const dark = nightFraction(altitude[index])
        day ||= dark < 1
        night ||= dark > 0
      }
    }
  }
  return { altitude, day, night }
}

export const globeURL = (time: number) => 'sunlight://' + Number(time) + '/{z}/{x}/{y}'

export async function globeTile({ url }: { url: string }, { signal }: AbortController) {
  const [time, z, x, y] = url.slice('sunlight://'.length).split('/').map(Number)
  const { altitude, day, night } = tileSunlight(sunVector(time), z, x, y)
  async function load(name: string, layer: string) {
    const src =
      z <= 2
        ? `/${name}-${z}-${y}-${x}.jpg`
        : `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${layer}/default/GoogleMapsCompatible_Level8/${z}/${y}/${x}.jpeg`
    return tiles.read(src, signal)
  }
  const [surface, lights] = await Promise.all([
    day && load('marble', 'BlueMarble_ShadedRelief'),
    night && load('lights', 'VIIRS_CityLights_2012'),
  ])
  signal.throwIfAborted()
  if (!surface && lights) return { data: await createImageBitmap(lights) }
  if (!surface) throw Error('Нет данных освещения')
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  async function pixels(blob: Blob) {
    const image = await createImageBitmap(blob)
    ctx.drawImage(image, 0, 0)
    image.close()
    return ctx.getImageData(0, 0, size, size)
  }
  const result = await pixels(surface)
  const cities = lights && (await pixels(lights)).data
  for (let i = 0; i < altitude.length; i++) {
    const s = altitude[i]
    const dark = nightFraction(s)
    const direct = (1 - dark) * (0.46 + 0.54 * Math.sqrt(Math.max(0, s)))
    for (let k = i * 4; k < i * 4 + 3; k++)
      result.data[k] = direct * result.data[k] + (dark && cities ? dark * cities[k] : 0)
  }
  return { data: await createImageBitmap(result) }
}
