import type { CityMap } from './types.ts'
// Cache source bytes, not GPU textures or the time-dependent day/night composite.
// A fresh ArrayBuffer for each vector reader survives transfers to MapLibre workers.
export class TileCache {
  limit: number
  bytes: number
  entries: Map<string, Blob>
  pending: Map<string, Promise<Blob>>
  constructor(limit = 256 * 1024 * 1024) {
    this.limit = limit
    this.bytes = 0
    this.entries = new Map()
    this.pending = new Map()
  }

  async read(url: string, signal: AbortSignal | undefined, priority: RequestPriority = 'auto') {
    signal?.throwIfAborted()
    const hit = this.entries.get(url)
    if (hit) {
      this.entries.delete(url)
      this.entries.set(url, hit)
      return hit
    }
    // A zoom change cancels the reader, not the shared download.
    if (!this.pending.has(url)) {
      const job = this.download(url, priority).finally(() => this.pending.delete(url))
      this.pending.set(url, job)
    }
    const blob = await this.pending.get(url)!
    signal?.throwIfAborted()
    return blob
  }

  async download(url: string, priority: RequestPriority) {
    const response = await fetch(url, { priority, cache: 'force-cache', signal: AbortSignal.timeout(15000) })
    if (!response.ok) throw Object.assign(Error('Tile HTTP ' + response.status), { status: response.status })
    const blob = await response.blob()
    if (!blob.size || blob.size > this.limit) return blob
    while (this.bytes + blob.size > this.limit) {
      const oldest = this.entries.keys().next().value!
      this.bytes -= this.entries.get(oldest)!.size
      this.entries.delete(oldest)
    }
    this.entries.set(url, blob)
    this.bytes += blob.size
    return blob
  }
}

export const tiles = new TileCache()
const planet = 'https://tiles.openfreemap.org/planet/'

export function transformRequest(url: string, type?: string) {
  return { url: type === 'Tile' && url.startsWith(planet) ? url.replace(planet, 'citycache://') : url }
}

export async function cityTile({ url }: { url: string }, { signal }: AbortController) {
  const blob = await tiles.read(url.replace('citycache://', planet), signal)
  return { data: await blob.arrayBuffer() }
}

export function tileXY(lng: number, lat: number, z: number) {
  const n = 2 ** z
  const rad = (Math.max(-85.051128, Math.min(85.051128, lat)) * Math.PI) / 180
  return [((180 + lng) / 360) * n, ((1 - Math.asinh(Math.tan(rad)) / Math.PI) * n) / 2]
}

export function warmCity(map: CityMap, [lng, lat]: number[], z = 14) {
  const template = map.getSource<import('maplibre-gl').VectorTileSource>('city')!?.tiles?.[0]
  if (!template?.startsWith(planet)) return
  const [x, y] = tileXY(lng, lat, z)
  // Just the four nearest tiles. The viewport and POI queries reuse these jobs.
  for (const i of [Math.round(x) - 1, Math.round(x)]) {
    for (const j of [Math.round(y) - 1, Math.round(y)]) {
      if (i < 0 || j < 0 || i >= 2 ** z || j >= 2 ** z) continue
      const url = template.replace('{z}', String(z)).replace('{x}', String(i)).replace('{y}', String(j))
      tiles.read(url, undefined, 'low').catch(() => {}) // A visible request can retry.
    }
  }
}

// MapLibre can floor or round its source zoom. Upgrade before the next integer,
// then keep that level down to the half-step when reversing direction.
export function tileLevel(zoom: number, previous = -1) {
  const base = Math.floor(zoom)
  return zoom >= base + (previous > base ? 0.5 : 0.72) ? base + 1 : base
}

export function trackDetail(map: CityMap) {
  const levels = new Map<string, number>()
  function update() {
    for (const id of ['city', 'overview', 'lights']) {
      const source = map.getSource(id)
      if (!source) continue
      const zoom = map.getZoom() + Math.log2(512 / source.tileSize)
      const previous = levels.get(id)
      const level = tileLevel(zoom, previous)
      // Above the native PBF limit, retain normal style evaluation at integer zooms.
      source.roundZoom = level > Math.floor(zoom) && zoom < source.maxzoom
      levels.set(id, level)
      if (id === 'city' && previous !== undefined && level > previous) warm()
    }
  }
  function warm() {
    const next = (levels.get('city') ?? 0) + 1
    if (next >= 8 && next <= 14) warmCity(map, map.getCenter().toArray(), next)
  }
  map.setSourceTileLodParams(4, 4, 'city')
  // At steep pitch MapLibre calculates each tile separately. Snap the distance
  // penalty to our stable centre level, otherwise crossing an integer can
  // actually drop the far row of tiles when roundZoom switches off.
  const source = map.getSource<import('maplibre-gl').VectorTileSource>(
    'city',
  ) as import('maplibre-gl').VectorTileSource & {
    calculateTileZoom: import('maplibre-gl').CalculateTileZoomFunction
  }
  const byDistance = source.calculateTileZoom
  source.calculateTileZoom = (z, ...args) => {
    const local = byDistance(z, ...args)
    if (local >= source.maxzoom) return Math.floor(local)
    return Math.min(source.maxzoom, (levels.get('city') ?? Math.floor(z)) + Math.round(local - z))
  }
  update()
  map.on('zoom', update)
  map.on('moveend', warm)
  map.once('idle', warm)
}
