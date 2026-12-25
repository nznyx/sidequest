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

export const globeURL = (time: number) => 'sunlight://' + Math.floor(time / 60000) * 60000 + '/{z}/{x}/{y}'

// If a local texture is missing or undecodable, crop the same area from its
// parent. Apply the light mask at the requested resolution, not the parent's.
async function texture(name: string, layer: string, z: number, x: number, y: number, signal: AbortSignal) {
  if (z > 2) {
    const src = `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${layer}/default/GoogleMapsCompatible_Level8/${z}/${y}/${x}.jpeg`
    return createImageBitmap(await tiles.read(src, signal))
  }
  for (let level = z; ; level--) {
    const scale = 2 ** (z - level)
    // The bundled VIIRS level zero is empty. Use shaded relief for that last resort.
    const relief = level === 0 && name === 'lights'
    const src = `/${relief ? 'marble' : name}-${level}-${Math.floor(y / scale)}-${Math.floor(x / scale)}.jpg`
    try {
      const blob = await tiles.read(src, signal, 'high')
      const width = size / scale
      const bitmap = await createImageBitmap(blob, (x % scale) * width, (y % scale) * width, width, width)
      if (!relief) return bitmap
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = width
      const ctx = canvas.getContext('2d')!
      ctx.fillStyle = '#000020'
      ctx.fillRect(0, 0, width, width)
      ctx.globalAlpha = 0.1
      ctx.drawImage(bitmap, 0, 0)
      bitmap.close()
      return createImageBitmap(canvas)
    } catch (e) {
      if (!level || signal.aborted) throw e
    }
  }
}

async function shade(sun: Sun, z: number, x: number, y: number, signal: AbortSignal) {
  const { altitude, day, night } = tileSunlight(sun, z, x, y)
  const [surface, lights] = await Promise.all([
    day && texture('marble', 'BlueMarble_ShadedRelief', z, x, y, signal),
    night && texture('lights', 'VIIRS_CityLights_2012', z, x, y, signal),
  ])
  signal.throwIfAborted()
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  function pixels(image: ImageBitmap) {
    ctx.drawImage(image, 0, 0, size, size)
    image.close()
    return ctx.getImageData(0, 0, size, size)
  }
  if (!surface && lights) return pixels(lights)
  if (!surface) throw Error('Нет данных освещения')
  const result = pixels(surface)
  const cities = lights && pixels(lights).data
  for (let i = 0; i < altitude.length; i++) {
    const s = altitude[i]
    const dark = nightFraction(s)
    const direct = (1 - dark) * (0.46 + 0.54 * Math.sqrt(Math.max(0, s)))
    for (let k = i * 4; k < i * 4 + 3; k++)
      result.data[k] = direct * result.data[k] + (dark && cities ? dark * cities[k] : 0)
  }
  return result
}

export async function globeTile({ url }: { url: string }, { signal }: AbortController) {
  const [time, z, x, y] = url.slice('sunlight://'.length).split('/').map(Number)
  const sun = sunVector(time)
  if (z > 0) return { data: await createImageBitmap(await shade(sun, z, x, y, signal)) }

  // Publish a complete globe in one texture. Rotating never has to request
  // a hidden quadrant, and a light update swaps all sixteen pieces together.
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size * 4
  const ctx = canvas.getContext('2d')!
  await Promise.all(
    Array.from({ length: 16 }, async (_, i) => {
      const col = i % 4
      const row = Math.floor(i / 4)
      ctx.putImageData(await shade(sun, 2, col, row, signal), col * size, row * size)
    }),
  )
  signal.throwIfAborted()
  return { data: await createImageBitmap(canvas) }
}
