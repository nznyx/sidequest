import type { Sky, CityMap } from './types.ts'
import type {
  StyleSpecification,
  LightSpecification,
  RasterTileSource,
  ExpressionSpecification,
} from 'maplibre-gl'
import { globeLight, globeURL, sunVector } from './globe.ts'
import { venueIcons } from './places.ts'
const name = ['coalesce', ['get', 'name:ru'], ['get', 'name']]
const isClass = (...classes: string[]): ExpressionSpecification => [
  'in',
  ['get', 'class'],
  ['literal', classes],
]
const scale = (...stops: unknown[]): ExpressionSpecification =>
  ['interpolate', ['linear'], ['zoom'], ...stops] as ExpressionSpecification
const layer = <P extends object>(
  id: string,
  source: string,
  type: string,
  paint: P,
  minzoom = 0,
  filter?: unknown,
  layout?: object,
) => ({
  id,
  source: 'city',
  'source-layer': source,
  type,
  paint,
  minzoom,
  ...(!!filter && { filter }),
  ...(layout && { layout }),
})
const fill = (id: string, source: string, color: string, filter?: unknown) =>
  layer(id, source, 'fill', { 'fill-color': color }, 0, filter)
const line = (id: string, filter: unknown, color: string, widths: number[], minzoom?: number) =>
  layer(
    id,
    'transportation',
    'line',
    {
      'line-color': color,
      'line-width': scale(...widths),
    },
    minzoom,
    filter,
    { 'line-cap': 'round', 'line-join': 'round' },
  )
const label = (
  id: string,
  source: string,
  size: unknown,
  color: string,
  minzoom: number,
  filter?: unknown,
  extra?: object,
) =>
  layer(
    id,
    source,
    'symbol',
    {
      'text-color': color,
      'text-halo-color': '#171733',
      'text-halo-width': 1.5,
    },
    minzoom,
    filter,
    { 'text-font': ['Noto Sans Regular'], 'text-field': name, 'text-size': size, ...extra },
  )

const towerColors = (low: string, mid: string, tall: string) => [
  'interpolate',
  ['linear'],
  ['coalesce', ['get', 'render_height'], 6],
  0,
  low,
  22,
  mid,
  65,
  tall,
]
export const streetFilter: ExpressionSpecification = [
  'all',
  ['has', 'name'],
  ['!', isClass('path', 'service', 'track', 'rail', 'transit')],
]
const main = isClass('motorway', 'trunk', 'primary', 'secondary', 'tertiary')
export const businesses: ExpressionSpecification = [
  'all',
  ['==', ['geometry-type'], 'Point'],
  ['any', ['has', 'name'], ['has', 'name:ru']],
  isClass(
    'shop',
    'grocery',
    'cafe',
    'bakery',
    'restaurant',
    'fast_food',
    'bar',
    ...venueIcons.med,
    'supermarket',
    'lodging',
    'post',
    'outpost',
    'parcel_locker',
    'post_office',
    'mall',
    'convenience',
    'ice_cream',
    'pub',
    ...venueIcons.park,
    ...venueIcons.gift,
    ...venueIcons.sport,
    ...venueIcons.sight,
    'hairdresser',
    'laundry',
    'butcher',
    'clothing_store',
    'alcohol_shop',
    'bicycle',
    'beauty',
    'clothing',
    'books',
  ),
]

const empty = () => ({ type: 'geojson', data: { type: 'FeatureCollection', features: [] }, maxzoom: 20 })
const symbolSize = scale(14, 0.84, 17, 1.05)
const fade = scale(11, 0, 12.4, 1)
// The facade and rooms share one camera. Only the building containing the
// apartment fades away, continuously in either direction of the zoom gesture.
// z13 contains outlines only. By z14 the detailed tiles can supply real heights.
// Scale raised bases with the roof so bridges and overhangs rise from ground too.
function rise(property: string) {
  const height = ['*', ['number', ['get', property], 0], ['number', ['feature-state', 'rise'], 1]]
  return scale(14, 0, 15, ['*', 0.55, height], 16, height)
}
const towers = layer(
  'towers',
  'building',
  'fill-extrusion',
  {
    'fill-extrusion-color': towerColors('#464164', '#645488', '#bf84b1'),
    'fill-extrusion-height': rise('render_height'),
    'fill-extrusion-base': rise('render_min_height'),
    'fill-extrusion-opacity': scale(14, 0, 14.55, 0.94),
  },
  13,
  ['!=', ['get', 'hide_3d'], true],
)
export const style = {
  projection: { type: 'globe' },
  sky: {
    'sky-color': '#735c90',
    'sky-horizon-blend': 0.64,
    'horizon-color': '#fac0b1',
    'fog-color': '#efc0cc',
    'horizon-fog-blend': 0.45,
    'atmosphere-blend': scale(0, 0.85, 5, 0),
  },
  version: 8,
  sources: {
    priorities: empty(),
    selection: empty(),
    interior: empty(),
    buildingSection: empty(),
    glow: empty(),
    overview: {
      type: 'raster',
      tileSize: 1024,
      maxzoom: 0,
      tiles: [globeURL(Date.now())],
      attribution:
        '<a href="https://worldview.earthdata.nasa.gov/" target="_blank" rel="noopener">NASA · Blue Marble / VIIRS 2012</a>',
    },
    lights: {
      type: 'raster',
      tileSize: 192,
      minzoom: 3,
      maxzoom: 8,
      tiles: [globeURL(Date.now())],
    },
    city: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
  },
  glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
  light: { anchor: 'viewport', color: '#ffe2ff', intensity: 0.48, position: [1.4, 195, 40] },
  layers: [
    { id: 'base', type: 'background', paint: { 'background-color': '#282440' } },
    fill('green', 'landcover', '#1d4149', isClass('wood', 'grass', 'wetland')),
    fill('yards', 'landuse', '#211e38', isClass('residential', 'commercial', 'industrial')),
    fill(
      'parks',
      'landuse',
      '#205153',
      isClass('grass', 'park', 'garden', 'forest', 'recreation_ground', 'cemetery'),
    ),
    fill('park', 'park', '#214753', isClass('national_park', 'nature_reserve')),
    fill('water', 'water', '#114667'),
    layer('waterway', 'waterway', 'line', { 'line-color': '#105471', 'line-width': scale(8, 0.5, 15, 4) }),
    layer(
      'bank',
      'water',
      'line',
      { 'line-color': '#22c6ea', 'line-width': scale(9, 0.1, 14, 1.3, 18, 3), 'line-opacity': 0.55 },
      9,
    ),
    layer(
      'border',
      'boundary',
      'line',
      { 'line-color': '#8179a0', 'line-width': 1, 'line-dasharray': [4, 3] },
      3,
      ['<=', ['get', 'admin_level'], 4],
    ),
    {
      id: 'overview',
      type: 'raster',
      source: 'overview',
      maxzoom: 7,
      paint: {
        'raster-opacity': scale(0, 1, 5, 1, 7, 0),
        'raster-saturation': 0.15,
        'raster-fade-duration': 300,
      },
    },
    {
      id: 'planet',
      type: 'raster',
      source: 'lights',
      minzoom: 1.6,
      maxzoom: 9,
      paint: {
        'raster-opacity': scale(1.6, 0, 2.8, 1, 6, 1, 7.5, 0.4, 9, 0),
        'raster-saturation': 0.12,
        'raster-fade-duration': 300,
      },
    },
    line(
      'paths',
      isClass('path', 'track', 'service', 'pedestrian'),
      '#494462',
      [12, 0.3, 15, 1.5, 18, 6],
      12,
    ),
    line('rails', isClass('rail', 'transit'), '#635378', [11, 0.6, 16, 2], 10),
    line(
      'streets',
      isClass('minor', 'unclassified', 'residential', 'living_street'),
      '#666186',
      [11, 0.3, 13, 1.5, 15, 3.8, 18, 16],
      10,
    ),
    line('avenue-edge', main, '#514364', [7, 0.6, 12, 4, 14, 7, 17, 18], 6),
    line('avenues', main, '#a396bd', [6, 0.3, 11, 1.1, 14, 3.6, 17, 14], 6),
    line(
      'highways',
      isClass('motorway', 'primary', 'trunk'),
      '#ee9bbb',
      [6, 0.3, 11, 1.2, 14, 3.2, 17, 13],
      5,
    ),
    {
      ...line('lamplit', main, '#ffb45c', [6, 3, 13, 9, 16, 22, 18, 40], 10),
      paint: {
        'line-color': '#ffb45c',
        'line-opacity': 0,
        'line-width': scale(7, 3, 13, 10, 16, 24, 18, 42),
        'line-blur': scale(7, 4, 13, 7, 17, 18),
      },
    },
    layer(
      'footprints',
      'building',
      'fill',
      { 'fill-color': '#3d3856', 'fill-outline-color': '#534971', 'fill-opacity': scale(12.75, 0, 13.55, 1) },
      12,
    ),
    towers,
    {
      id: 'glows',
      source: 'glow',
      type: 'circle',
      minzoom: 13.5,
      paint: {
        'circle-radius': scale(14, 2, 16, 6, 19, 16),
        'circle-color': '#ffa656',
        'circle-opacity': scale(14, 0, 14.7, 0.6),
        'circle-blur': 0.87,
      },
    },
    {
      id: 'bulbs',
      source: 'glow',
      type: 'circle',
      minzoom: 13.5,
      paint: {
        'circle-radius': scale(14, 0.6, 16, 1.4, 19, 2.1),
        'circle-color': '#ffe6af',
        'circle-opacity': scale(14, 0, 14.7, 0.88),
        'circle-blur': 0.25,
      },
    },
    {
      id: 'buildingSection',
      source: 'buildingSection',
      minzoom: 17,
      type: 'fill-extrusion',
      paint: {
        'fill-extrusion-color': ['coalesce', ['get', 'color'], towers.paint['fill-extrusion-color']],
        'fill-extrusion-height': ['get', 'height'],
        'fill-extrusion-base': ['get', 'base'],
        'fill-extrusion-opacity': scale(17.65, 0, 18.4, 1),
      },
    },
    {
      id: 'rooms',
      source: 'interior',
      minzoom: 17,
      type: 'fill-extrusion',
      paint: {
        'fill-extrusion-color': ['get', 'color'],
        'fill-extrusion-vertical-gradient': false,
        'fill-extrusion-height': ['get', 'height'],
        'fill-extrusion-base': ['get', 'base'],
        'fill-extrusion-opacity': scale(17.65, 0, 18.4, 1),
      },
    },
    // Draw the translucent roof last so its depth cannot hide the floor during a zoom.
    {
      ...towers,
      id: 'homeShell',
      filter: ['==', ['literal', true], false],
      paint: { ...towers.paint, 'fill-extrusion-opacity': scale(14, 0, 14.55, 0.94, 17.65, 0.94, 18.4, 0) },
    },
    label('city', 'place', scale(4, 12, 12, 19), '#e5e0ff', 2.4, isClass('city', 'country', 'town')),
    label('area', 'place', 13, '#c7bfeb', 11, isClass('suburb', 'quarter', 'village'), {
      'text-letter-spacing': 0.12,
    }),
    label('river', 'water_name', 13, '#75dcef', 9, ['==', ['geometry-type'], 'LineString'], {
      'symbol-placement': 'line',
      'text-letter-spacing': 0.16,
      'symbol-spacing': 450,
    }),
    label('venues', 'poi', scale(13, 11, 16, 12), '#eedcbf', 14, businesses, {
      'text-max-width': 9,
      'text-padding': scale(14, 16, 16, 8, 18, 3),
      'text-optional': true,
      'text-anchor': 'top',
      'text-offset': [0, 0.95],
      'icon-image': [
        'match',
        ['get', 'class'],
        ...Object.entries(venueIcons).flatMap(([icon, kinds]) => [kinds, icon]),
        'store',
      ],
      'icon-size': symbolSize,
      'icon-padding': scale(14, 10, 16, 5, 18, 2),
      'symbol-sort-key': [
        '+',
        ['coalesce', ['get', 'rank'], 100],
        ['case', isClass('bakery', 'cafe', 'grocery', 'pharmacy', 'supermarket', 'convenience'), 0, 8],
      ],
    }),
    label('street', 'transportation_name', scale(12, 10, 16, 13), '#d0cbe8', 12, streetFilter, {
      'symbol-placement': 'line',
      'symbol-spacing': 350,
      'text-max-angle': 32,
      'text-padding': 5,
    }),
    {
      id: 'priority',
      source: 'priorities',
      type: 'symbol',
      minzoom: 11,
      layout: {
        'icon-image': ['get', 'icon'],
        'icon-size': symbolSize,
        'icon-padding': 3,
        'icon-pitch-alignment': 'viewport',
        'symbol-sort-key': ['get', 'priority'],
        'text-font': ['Noto Sans Regular'],
        'text-field': [
          'step',
          ['zoom'],
          ['case', ['==', ['get', 'priority'], 3], '', ['get', 'name']],
          16,
          ['get', 'name'],
        ],
        'text-size': scale(13, 11, 16, 12),
        'text-max-width': 10,
        'text-padding': 2,
        'text-variable-anchor': ['top', 'bottom', 'left', 'right'],
        'text-radial-offset': 1,
        'text-optional': true,
      },
      paint: {
        'icon-opacity': fade,
        'text-opacity': fade,
        'text-color': '#ffd9a1',
        'text-halo-color': '#171733',
        'text-halo-width': 1.5,
      },
    },
    {
      id: 'focus-ring',
      type: 'circle',
      source: 'selection',
      paint: {
        'circle-color': '#1f193c',
        'circle-radius': 21,
        'circle-stroke-width': 2.8,
        'circle-stroke-color': 'white',
        'circle-pitch-alignment': 'viewport',
        'circle-pitch-scale': 'viewport',
      },
    },
    {
      id: 'focus-icon',
      type: 'symbol',
      source: 'selection',
      layout: {
        'icon-image': ['get', 'icon'],
        'icon-size': 1.85,
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
        'icon-pitch-alignment': 'viewport',
      },
      paint: { 'icon-opacity': 1 },
    },
    label('number', 'housenumber', 11, '#dbd6fb', 17, null, { 'text-field': ['get', 'housenumber'] }),
  ],
} as StyleSpecification

// Keep sources, downloaded tiles and icon placement intact when the light changes.
const palettes: Record<string, Record<string, unknown> & { light: LightSpecification }> = {
  sunrise: {
    base: '#f3d9d3',
    yards: '#efc8bf',
    green: '#98c8b2',
    parks: '#abd1bb',
    park: '#83bfb0',
    water: '#78b5c8',
    waterway: '#8fcbd3',
    bank: '#fee1b2',
    paths: '#ffe6d4',
    rails: '#ba8f9e',
    streets: '#fff2d6',
    'avenue-edge': '#d99d9c',
    avenues: '#ffebbc',
    highways: '#fa9056',
    footprints: '#bd97b0',
    outline: '#997797',
    towers: towerColors('#f0b9a2', '#f8caaa', '#ffe699'),
    city: '#392446',
    area: '#663962',
    river: '#2a5263',
    venues: '#563043',
    priority: '#6d2345',
    street: '#5c3452',
    number: '#714369',
    halo: '#fff0df',
    light: { anchor: 'map', color: '#ffe2ae', intensity: 0.5, position: [1.4, 110, 73] },
  },
  sunset: {
    base: '#52345b',
    yards: '#492e52',
    green: '#335554',
    parks: '#385f5c',
    park: '#426865',
    water: '#385380',
    waterway: '#415891',
    bank: '#d7add1',
    paths: '#794961',
    rails: '#7c5c7e',
    streets: '#bd7192',
    'avenue-edge': '#925466',
    avenues: '#ffad72',
    highways: '#ff7b78',
    footprints: '#693e66',
    outline: '#875978',
    towers: towerColors('#985470', '#c36380', '#ffb776'),
    city: '#fff1d3',
    area: '#ffd4d9',
    river: '#a2e3ff',
    venues: '#ffe2b8',
    priority: '#ffe69b',
    street: '#ffe5d9',
    number: '#ffc3b5',
    halo: '#381732',
    light: { anchor: 'map', color: '#ffcb93', intensity: 0.55, position: [1.4, 255, 75] },
  },
  day: {
    base: '#ebe5ef',
    yards: '#e3dfeb',
    green: '#98dabe',
    parks: '#99dcb7',
    park: '#a7ddc9',
    water: '#80c9e8',
    waterway: '#7bc6ea',
    bank: '#46aaca',
    border: '#968fa9',
    paths: '#fdfaff',
    rails: '#c5a5bb',
    streets: '#fffdfd',
    'avenue-edge': '#d7c6db',
    avenues: '#fff8e9',
    highways: '#ffbf88',
    footprints: '#c2bbd4',
    outline: '#aaa3c1',
    towers: towerColors('#dfd9ed', '#cec6e7', '#f8bdc6'),
    priority: '#5d2456',
    city: '#282441',
    area: '#574470',
    river: '#05537a',
    venues: '#442e4d',
    street: '#5f516b',
    number: '#574469',
    halo: '#fff8f8',
    light: { anchor: 'viewport', color: '#fff8ee', intensity: 0.38, position: [1.4, 200, 30] },
  },
  night: {
    base: '#12182e',
    yards: '#13172c',
    green: '#11323d',
    parks: '#123f44',
    park: '#18434b',
    water: '#082649',
    waterway: '#093556',
    bank: '#2fe7fe',
    border: '#79739c',
    paths: '#313b5f',
    rails: '#413d68',
    streets: '#455582',
    'avenue-edge': '#363455',
    avenues: '#918bdb',
    highways: '#ff84ac',
    footprints: '#252a49',
    outline: '#393963',
    towers: towerColors('#2d345a', '#424581', '#966bb8'),
    city: '#ebeaff',
    area: '#aeaedd',
    river: '#73ddff',
    venues: '#ffdfb6',
    street: '#cfccfc',
    number: '#c6c8ed',
    halo: '#11152b',
    light: { anchor: 'viewport', color: '#c1d9ff', intensity: 0.47, position: [1.4, 210, 60] },
  },
}
const priorityColor = (normal: unknown, green: string) => [
  'case',
  ['==', ['get', 'icon'], 'park'],
  green,
  normal,
]
export function illuminate(map: CityMap, { theme, overcast, altitude, azimuth, date }: Sky, indoors = false) {
  const colors = palettes[theme]
  for (const { id, paint } of style.layers) {
    for (const [property, original] of Object.entries(paint || {})) {
      if (!property.endsWith('color')) continue
      let value = original
      if (colors) {
        if (property === 'text-halo-color') value = colors.halo
        else if (property === 'fill-outline-color') value = colors.outline
        else if (id === 'buildingSection') value = ['coalesce', ['get', 'color'], colors.towers]
        else value = colors[id === 'homeShell' ? 'towers' : id] || original
      }
      if (id === 'priority' && property === 'text-color')
        value = priorityColor(value, theme === 'day' || theme === 'sunrise' ? '#08502c' : '#9bf2ac')
      map.setPaintProperty(id, property, value)
    }
  }
  const light = colors?.light || style.light!
  const sunny = altitude > 0 && ['sunrise', 'day', 'sunset'].includes(theme)
  const position = sunny
    ? [1.4, ((azimuth * 180) / Math.PI + 180) % 360, Math.min(83, 90 - (altitude * 180) / Math.PI)]
    : light.position
  const sourceURL = globeURL(date)
  for (const id of ['overview', 'lights']) {
    const source = map.getSource<RasterTileSource>(id)!
    if (source.tiles?.[0] !== sourceURL) source.setTiles([sourceURL])
  }
  const orbit = globeLight(sunVector(date))
  const local = indoors
    ? { anchor: 'viewport', position: [1.4, 215, 42], color: '#eef3ff', intensity: 0.32 }
    : { ...light, anchor: 'map', position, ...(overcast && { intensity: 0.22, color: '#d9e7ff' }) }
  // Switch while both the globe atmosphere and the city buildings are invisible.
  let globe: boolean | undefined
  function updateLight() {
    const far = map.getZoom() < 8
    if (far === globe) return
    globe = far
    map.setLight((far ? { anchor: 'map', position: orbit } : local) as LightSpecification)
  }
  updateLight()
  map.on('zoom', updateLight)
  const lit = theme === 'night' || theme === 'dusk'
  map.setPaintProperty('lamplit', 'line-opacity', lit ? 0.39 : theme === 'sunset' ? 0.2 : 0)
  map.setSky({
    'sky-color': lit ? '#090d21' : theme === 'day' ? '#86b6de' : '#90598c',
    'sky-horizon-blend': 0.65,
    'horizon-color': lit ? '#535883' : theme === 'day' ? '#d8effa' : '#ffc698',
    'fog-color': lit ? '#282543' : theme === 'day' ? '#d7eaf1' : '#ecada5',
    'horizon-fog-blend': 0.4,
    'atmosphere-blend': scale(0, 0.72, 5, 0) as ExpressionSpecification,
  })
  return () => map.off('zoom', updateLight)
}
