import test from 'node:test'
import assert from 'node:assert/strict'
import { daylight } from '../src/daylight.ts'
import { preset, searchTerm } from '../src/places.ts'

test('Daylight follows the viewed location and switches to local time offline', () => {
  const time = Date.UTC(2026, 1, 1) / 1000
  const sky = { daily: { sunrise: [time + 6 * 3600], sunset: [time + 15 * 3600] } }
  assert.equal(daylight((time + 5 * 3600) * 1000, sky), 'night')
  assert.equal(daylight((time + 6 * 3600) * 1000, sky), 'sunrise')
  assert.equal(daylight((time + 10 * 3600) * 1000, sky), 'day')
  assert.equal(daylight((time + 15 * 3600 + 600) * 1000, sky), 'sunset')
  assert.equal(daylight((time + 20 * 3600) * 1000, sky), 'night')
  assert.equal(daylight(time * 1000, { current: { is_day: 1 } }), 'day')
  assert.equal(daylight(new Date(2026, 1, 1, 21).getTime(), null), 'night')
})

test('Use the same mission preset for tile and Photon kinds, excluding Ozon ATMs', () => {
  assert.equal(searchTerm('ПВЗ Озон'), 'Ozon')
  assert.equal(searchTerm('Озон на Марата'), 'Ozon на Марата')
  assert.equal(preset('outpost', 'Ozon', 'shop'), 'parcel')
  assert.equal(preset('atm', 'Ozon Банк'), 'other')
  assert.equal(preset('post', 'СДЭК', 'post_office'), 'parcel')
  assert.equal(preset('pharmacy', 'Аптека'), 'pharmacy')
  assert.equal(preset('pharmacy', 'Магнит Аптека'), 'pharmacy')
  assert.equal(searchTerm('аптека столлички'), 'Столички')
  assert.equal(brand('Столичка'), brand('Столички'))
  assert.equal(preset('restaurant'), 'food')
  assert.equal(preset('cinema'), 'date')
  assert.equal(preset('park'), 'walk')
  assert.equal(preset('fitness_centre'), 'workout')
  assert.equal(preset('shop', 'Сувениры', 'gift'), 'gift')
  assert.equal(preset('pitch'), 'workout')
  assert.equal(preset('minor', 'Театральная аллея'), 'walk')
  assert.equal(preset('cafe'), 'coffee')
})

import { lighting, weatherType } from '../src/daylight.ts'
import { brand, matchBrand, mergeFavorites, fromFeature } from '../src/places.ts'
import { symbolStyle } from '../src/poi.ts'
import { alleyPoint, mergePoints, priorities } from '../src/priorities.ts'
import {
  projectPlan,
  interiorFeatures,
  buildingSection,
  cameraElevation,
  insideFloor,
  animateBuildings,
} from '../src/scenery.ts'
import { floorParts, floorTargets, planCamera, showTarget } from '../src/interior.ts'
import { actionFor, normalizePlan } from '../server/plan.ts'
import { globeLight, nightFraction, sunVector, tileSunlight } from '../src/globe.ts'
import { TileCache, tiles, transformRequest, cityTile, tileLevel, warmCity } from '../src/tiles.ts'
import { style } from '../src/mapStyle.ts'
import example from '../server/example.json' with { type: 'json' }

test('The tile LRU counts bytes, refreshes hits and does not evict for oversized tiles', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async (key) => new Response(key))
  assert.equal(tiles.limit, 256 * 1024 * 1024)
  const cache = new TileCache(6)
  for (const key of ['aa', 'bbb', 'aa', 'cc', '1234567', 'aa', 'bbb']) await cache.read(key)
  assert.deepEqual(
    fetch.mock.calls.map((c) => c.arguments[0]),
    ['aa', 'bbb', 'cc', '1234567', 'bbb'],
  )
  assert.equal(cache.bytes, 5)
  await cache.read('123456')
  assert.equal(cache.bytes, 6)
  assert.equal(cache.entries.size, 1)
})

test('A cancelled reader leaves the shared download intact and a failed tile retries', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url) => new Response(url))
  const cache = new TileCache()
  const abort = new AbortController()
  const a = cache.read('day', abort.signal)
  const b = cache.read('day')
  abort.abort()
  await assert.rejects(a, { name: 'AbortError' })
  assert.equal(await (await b).text(), 'day')
  assert.equal(await cache.read('day'), await b)
  assert.equal(fetch.mock.callCount(), 1)
  fetch.mock.mockImplementationOnce(async () => new Response(null, { status: 503 }))
  await assert.rejects(cache.read('night'), { status: 503 })
  assert.equal(await (await cache.read('night')).text(), 'night')
  assert.equal(fetch.mock.callCount(), 3)
})

test('A prefetched city tile survives worker transfer and remains available to POI search', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url) => new Response(url))
  const base = 'https://tiles.openfreemap.org/planet/example/'
  warmCity({ getSource: () => ({ tiles: [base + '{z}/{x}/{y}.pbf'] }) }, [0, 0])
  const url = base + '14/8192/8192.pbf'
  const req = transformRequest(url, 'Tile')
  const { data } = await cityTile(req, new AbortController())
  structuredClone(data, { transfer: [data] })
  assert.equal(data.byteLength, 0)
  assert.equal(await (await tiles.read(url)).text(), url)
  assert.equal(new TextDecoder().decode((await cityTile(req, new AbortController())).data), url)
  assert.equal(fetch.mock.callCount(), 4)
  assert.equal(transformRequest(url, 'Source').url, url)
  assert.equal(transformRequest('/api/state', 'Tile').url, '/api/state')
})

test('Small reversals around either zoom boundary retain the selected detail', () => {
  let level = 13
  for (const [zoom, expected] of [
    [13.7199, 13],
    [13.7201, 14],
    [13.7199, 14],
    [14.0001, 14],
    [13.9999, 14],
    [13.5001, 14],
    [13.4999, 13],
    [13.5001, 13],
    [9.1, 9],
  ]) {
    level = tileLevel(zoom, level)
    assert.equal(level, expected)
  }
  assert.equal(insideFloor(18.3999, false), false)
  assert.equal(insideFloor(18.4001, false), true)
  assert.equal(insideFloor(18.3999, true), true)
  assert.equal(insideFloor(18.0999, true), false)
})

test('Late buildings rise once, even when adjacent tiles share IDs', (t) => {
  let loaded, frame
  const heights = []
  const map = {
    on: (_, handler) => {
      loaded = handler
    },
    off: () => {},
    getZoom: () => 16,
    setFeatureState: ({ id }, { rise }) => heights.push([id, rise]),
    removeFeatureState: ({ id }) => heights.push([id, 1]),
  }
  t.mock.method(performance, 'now', () => 1000)
  const win = {
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (cb) => {
      frame = cb
      return 1
    },
    cancelAnimationFrame: () => {},
  }
  Object.assign(globalThis, win)
  t.after(() => {
    for (const key of Object.keys(win)) delete globalThis[key]
  })
  const stop = animateBuildings(map)
  const event = {
    sourceId: 'city',
    tile: {
      state: 'loaded',
      tileID: { canonical: { z: 14 } },
      querySourceFeatures: (out) => out.push({ id: 42 }),
    },
  }
  loaded(event)
  frame(1210)
  loaded(event)
  frame(1420)
  loaded(event)
  stop()
  assert.deepEqual(heights, [
    [42, 0],
    [42, 0.5],
    [42, 1],
  ])
})

test('The globe follows UTC and the seasons, using the same Sun for the tiles and the atmosphere', () => {
  const rad = Math.PI / 180
  const dec = sunVector(Date.parse('2026-12-21T17:26:57Z'))
  const jun = sunVector(Date.parse('2026-06-21T17:26:57Z'))
  const mar = sunVector(Date.parse('2026-03-20T14:46:00Z'))
  assert.ok(Math.abs(Math.asin(dec.north) / rad + 23.44) < 0.1)
  assert.ok(Math.abs(Math.atan2(dec.east, dec.greenwich) / rad + 82.16) < 0.35)
  assert.ok(Math.abs(Math.asin(jun.north) / rad - 23.44) < 0.1)
  assert.ok(Math.abs(Math.asin(mar.north) / rad) < 0.25)
  for (const sun of [dec, jun, mar]) {
    const [, azimuth, polar] = globeLight(sun)
    // Decode the map light with the axes used by MapLibre's atmosphere.
    const a = (azimuth + 90) * rad,
      p = polar * rad
    assert.ok(Math.abs(-Math.cos(a) * Math.sin(p) - sun.east) < 1e-6)
    assert.ok(Math.abs(-Math.sin(a) * Math.sin(p) - sun.north) < 1e-6)
    assert.ok(Math.abs(-Math.cos(p) - sun.greenwich) < 1e-6)
  }
})

test('Only pixels below the horizon receive city lights in both globe layers', () => {
  const winter = sunVector(Date.parse('2026-12-21T17:26:57Z'))
  const summer = sunVector(Date.parse('2026-06-21T17:26:57Z'))
  function sample(sun, z, lat, lng) {
    const scale = 2 ** z
    const x = ((lng + 180) / 360) * scale
    const y = ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * scale
    const { altitude, day, night } = tileSunlight(sun, z, Math.floor(x), Math.floor(y))
    const dark = nightFraction(altitude[Math.floor((y % 1) * 256) * 256 + Math.floor((x % 1) * 256)])
    if (dark) assert.equal(night, true)
    if (dark < 1) assert.equal(day, true)
    return dark
  }
  for (const z of [0, 2, 6]) {
    assert.equal(sample(winter, z, 41, -74), 0)
    assert.equal(sample(winter, z, -23, -82), 0)
    assert.equal(sample(winter, z, 52, 13), 1)
    assert.equal(sample(winter, z, 80, -82), 1)
    assert.equal(sample(winter, z, -80, 98), 0)
    assert.equal(sample(summer, z, 80, 98), 0)
    assert.equal(sample(summer, z, -80, -82), 1)
  }
  // Street lights from the previous city may still be cached during a flight.
  for (const id of ['lamplit', 'bulbs', 'glows'])
    assert.ok(style.layers.find((l) => l.id === id).minzoom >= 10)
  assert.equal(nightFraction(0), 0)
  assert.ok(nightFraction(-0.09) > 0 && nightFraction(-0.09) < 1)
})

test('A hand-placed pickup replaces the nearby import, without merging different businesses', () => {
  const wb = { name: 'Wildberries', id: 'user-wb', lat: 59.92673, lng: 30.413326, preset: 'parcel' }
  const { points, names } = mergeFavorites({
    family: {
      names: [
        'ЦЕХ 85',
        'ВБ',
        'Спортивные площадки',
        'Озон',
        'Ростикс',
        'Фикс Прайс',
        'Булочные Ф. Вольчека',
        'Гипер Лента',
      ],
      points: [wb],
    },
    personal: { names: ['Цех85', 'Магнит'], points: [{ ...wb, id: 'my-wb' }] },
  })
  assert.equal(points.length, 1)
  assert.equal(points[0].scope, 'personal')
  assert.equal(points[0].icon, 'wb')
  for (const name of [
    'Цех85',
    'Wildberries',
    'Магнит',
    'Ozon',
    "Rostic's",
    'Fix Price',
    'Булочная Ф. Вольчека',
    'Лента',
  ])
    assert.equal(matchBrand(names, { name }), true, name)
  assert.equal(matchBrand(names, { name: 'Ozon Банк' }), false)
  const pitch = fromFeature({
    properties: { class: 'pitch' },
    geometry: { type: 'Point', coordinates: [1.5, 53] },
  })
  assert.equal(pitch.icon, 'sport')
  assert.equal(pitch.preset, 'workout')
  assert.ok(matchBrand(names, pitch))
  assert.equal(searchTerm('ВБ'), 'Wildberries')
  assert.equal(brand('Бургер Кинг'), brand('Burger King'))
  assert.equal(brand('Пятёрочка'), brand('пятерочка'))
  const merged = mergePoints([
    ...points,
    { ...wb, lng: wb.lng + 0.0001 },
    { ...wb, name: 'Ozon' },
    { ...wb, lat: wb.lat + 0.01 },
  ])
  assert.equal(merged.length, 3)
  assert.equal(merged[0].id, 'my-wb')
})

test('Important symbols fade before normal venues at the same scale', () => {
  const important = style.layers.find((l) => l.id === 'priority')
  const regular = style.layers.find((l) => l.id === 'venues')
  assert.ok(important.minzoom < regular.minzoom)
  assert.equal(regular.layout['text-optional'], true)
  assert.deepEqual(important.layout['icon-size'], regular.layout['icon-size'])
  assert.deepEqual(important.paint['icon-opacity'].slice(-4), [11, 0, 12.4, 1])
  assert.deepEqual(important.paint['icon-opacity'], important.paint['text-opacity'])
  const iceCream = fromFeature({
    layer: { id: 'venues' },
    properties: { name: 'Мороженое', class: 'ice_cream' },
    geometry: { type: 'Point', coordinates: [30.4, 59.9] },
  })
  assert.equal(iceCream.preset, 'food')
  assert.equal(iceCream.icon, 'coffee')
  assert.equal(
    fromFeature({
      layer: { id: 'venues' },
      properties: { name: 'Больница', class: 'hospital' },
      geometry: { type: 'Point', coordinates: [30.4, 59.9] },
    }).icon,
    'med',
  )
})

test('Manual local time changes lighting independently of weather, with no cast shadows', () => {
  const now = Date.UTC(2026, 6, 6, 16)
  const weather = {
    utc_offset_seconds: 10800,
    daily: { sunrise: [Date.UTC(2026, 6, 6, 1) / 1000], sunset: [Date.UTC(2026, 6, 6, 19) / 1000] },
  }
  for (const [clock, theme] of [
    ['03:15', 'dusk'],
    ['04:22', 'sunrise'],
    ['10:00', 'day'],
    ['21:33', 'sunset'],
    ['22:31', 'dusk'],
    ['23:56', 'night'],
  ]) {
    const sky = lighting(now, weather, '59.9,30.4', 'auto', clock)
    assert.equal(sky.theme, theme, clock)
  }
  assert.equal(lighting(now, null, '59.9,30.4', 'sunset', '').theme, 'sunset')
  assert.deepEqual([0, 2, 3, 45, 51, 61, 73, 95].map(weatherType), [
    'clear',
    'clouds',
    'overcast',
    'fog',
    'drizzle',
    'rain',
    'snow',
    'storm',
  ])
  const morning = lighting(now, weather, '59.9,30.4', 'auto', '09:00')
  const evening = lighting(now, weather, '59.9,30.4', 'auto', '18:00')
  assert.ok(morning.azimuth < 0 && evening.azimuth > 0)
  assert.ok(!style.sources.shadows)
  assert.ok(!style.layers.some((layer) => layer.id === 'shadow'))
})

test('The notification projects the same solids as the 3D map', () => {
  const { floors, floorHeight } = normalizePlan(example)
  const parts = floorParts(floors[0], floorHeight)
  const sink = parts.find((p) => p.object?.id === 'sink')
  const [x, y] = sink.ring[0]
  assert.ok(sink.top > sink.base)
  assert.ok(parts.every((p) => p.top > p.base && p.base >= 0 && p.top <= floorHeight))
  const camera = planCamera()
  assert.ok(camera.project(x, y, sink.top)[1] < camera.project(x, y, sink.base)[1])
  const treads = parts.filter((p) => p.object?.type === 'stairs')
  assert.ok(treads.length > 1 && treads.every((p, i) => !i || p.top < treads[i - 1].top))
})

test('The normal plan only labels useful actions and omits decorations without altering the editor', () => {
  const { floors, floorHeight } = normalizePlan(example)
  const targets = floors.flatMap((f) => floorTargets(f, floorHeight, []))
  assert.deepEqual(targets.map((t) => t.kind).sort(), [
    'coffeeMachine',
    'computer',
    'dryer',
    'sink',
    'tv',
    'vacuum',
    'washer',
  ])
  assert.equal(actionFor({ type: 'coffeeMachine' }), 'Приготовить кофе')
  assert.equal(actionFor({ type: 'vacuum' }), 'Пропылесосить квартиру')
  assert.equal(actionFor({ type: 'bed' }), undefined)
  const [floor] = floors
  const colors = () => floorParts(floor, floorHeight).map((part) => part.color)
  const before = colors()
  floor.rooms[0].color = 7
  floor.rooms[0].objects[0].finish = '#ff00ff'
  assert.deepEqual(colors(), before)
  const plant = (part) => part.object?.type === 'plant'
  assert.ok(!floorParts(floor, floorHeight).some(plant))
  assert.ok(floorParts(floor, floorHeight, true).some(plant))
})

test('Zoom reveals home actions in stages and room selection only exposes its own devices', () => {
  const { floors, floorHeight } = normalizePlan(example)
  const coffee = floorTargets(floors[0], floorHeight, []).find((t) => t.kind === 'coffeeMachine')
  assert.equal(showTarget(coffee, 1), false)
  assert.equal(showTarget(coffee, 1.6), true)
  assert.equal(showTarget(coffee, 1, 'kitchen'), true)
  const floor = floors[1]
  const targets = floorTargets(floor, floorHeight, [])
  const visible = (zoom, room) =>
    targets
      .filter((t) => showTarget(t, zoom, room))
      .map((t) => t.kind)
      .sort()
  assert.deepEqual(visible(1), [])
  assert.deepEqual(visible(1.6), ['dryer', 'vacuum'])
  assert.deepEqual(visible(2.56), ['computer', 'dryer', 'vacuum'])
  assert.deepEqual(visible(1, 'study'), ['computer'])
  const inside = { level: floor.level, room: 'study', object: 'computer' }
  const jobs = floorTargets(floor, floorHeight, [{ inside }])
  assert.deepEqual(
    jobs.filter((t) => showTarget(t, 0.6)).map((t) => t.kind),
    ['computer'],
  )
})

test('Matching object IDs on different floors do not share a mission marker', () => {
  const { floors, floorHeight } = normalizePlan(example)
  const stairs = { level: 3, room: 'living', object: 'stairs' }
  const tasks = [
    { inside: stairs },
    { inside: stairs },
    { inside: { level: 4, room: 'study', object: 'stairs' } },
  ]
  const [lower] = floorTargets(floors[0], floorHeight, tasks, null, true)
  const [upper] = floorTargets(floors[1], floorHeight, tasks, null, true)
  assert.equal(lower.tasks.length, 2)
  assert.equal(upper.tasks.length, 1)
  assert.deepEqual(lower.target, stairs)
  const selected = floorTargets(floors[0], floorHeight, tasks, { level: 3, room: 'kitchen', object: 'sink' })
  assert.equal(selected.filter((o) => o.selected).length, 1)
  assert.equal(selected.find((o) => o.selected).name, 'Раковина')
  assert.equal(floorTargets(floors[1], floorHeight, [], null, true).length, 0)
})

test('Floor positioning uses metres, rotation, storey and the selected furniture only', () => {
  const plan = normalizePlan(example)
  const home = { lat: 60, lng: 30 }
  const project = projectPlan(home, { ...plan, angle: 90, east: 5, north: 2 })
  assert.ok(Math.abs((project()[0] - 30) * 55660 - 5) < 1e-6)
  assert.ok(Math.abs((project()[1] - 60) * 111320 - 2) < 1e-6)
  assert.ok(project(0, 0)[1] > project(1, 0)[1])
  const third = interiorFeatures(home, plan, 3).features
  const fourth = interiorFeatures(home, plan, 4).features
  assert.ok(third.some((f) => f.properties.object === 'sink'))
  assert.ok(fourth.every((f) => f.properties.object !== 'sink'))
  assert.ok(fourth.some((f) => f.properties.object === 'bed'))
  assert.equal(Math.min(...third.map((f) => f.properties.base)), 6.2)
  assert.ok(Math.abs(Math.min(...fourth.map((f) => f.properties.base)) - 9.3) < 1e-6)
  for (const f of third) assert.deepEqual(f.geometry.coordinates[0][0], f.geometry.coordinates[0].at(-1))
})

test('The roof uncovers the real footprint without removing adjacent buildings or covering a courtyard', () => {
  const shell = [
    [0, 0],
    [0.001, 0],
    [0.001, 0.001],
    [0, 0.001],
    [0, 0],
  ]
  const shift = (ring, d) => ring.map(([x, y]) => [x + d, y])
  const hole = shell.map(([x, y]) => [0.0001 + x / 4, 0.0001 + y / 4])
  const other = shift(shell, 0.004)
  const geometry = { type: 'MultiPolygon', coordinates: [[shell, hole], [other]] }
  const features = [{ geometry, properties: { render_height: 19, render_min_height: 0 } }]
  const cut = buildingSection(features, [0.0007, 0.0002], 3.1)
  assert.equal(cut[0].properties.height, 3.1)
  assert.deepEqual(cut[0].geometry.coordinates, [shell, hole])
  const neighbour = cut.find((f) => f.properties.render_height)
  assert.equal(neighbour.properties.height, 19)
  assert.deepEqual(neighbour.geometry.coordinates, [other])
  assert.equal(cut.filter((f) => f.properties.height > 3.1 && f.properties.height < 3.2).length, 8)
  assert.deepEqual(buildingSection(features, [0.0002, 0.0002], 3.1), [])
  const ground = buildingSection(
    [{ geometry: { type: 'Polygon', coordinates: [shell] } }],
    [0.0006, 0.0001],
    0,
  )
  assert.ok(ground[0].properties.height > 0 && ground[0].properties.height < 0.18)
  const layer = (id) => style.layers.find((layer) => layer.id === id)
  const opacity = (id) => layer(id).paint['fill-extrusion-opacity']
  assert.deepEqual(opacity('buildingSection'), opacity('rooms'))
  assert.ok(style.layers.indexOf(layer('homeShell')) > style.layers.indexOf(layer('rooms')))
  assert.deepEqual(opacity('homeShell').slice(-2), [18.4, 0])
  assert.deepEqual(opacity('rooms').slice(-2), [18.4, 1])
})

test('The camera reaches the floor during zoom, then returns to street level without a jump', () => {
  const heights = Array.from({ length: 41 }, (_, i) => cameraElevation(16.6 + i * 0.05, 8, 12))
  assert.equal(heights[0], 0)
  assert.equal(heights.at(-1), 12)
  assert.ok(heights.some((h) => h > 5 && h < 7))
  for (let i = 1; i < heights.length; i++)
    assert.ok(heights[i] >= heights[i - 1] && heights[i] - heights[i - 1] < 0.6)
  assert.equal(cameraElevation(20, 240, 12), 0)
  assert.equal(cameraElevation(20, 145, 12), 6)
  assert.equal(cameraElevation(20, 0, 0), 0)
})

test('Custom venue colors override brand defaults and preserve the symbol', () => {
  const points = [
    { name: 'Wildberries', preset: 'parcel', lat: 60, lng: 30, color: 'blue' },
    { name: 'Зал', preset: 'workout', lat: 60, lng: 30, color: 'red' },
    { name: 'Подарки', preset: 'gift', lat: 60, lng: 30, color: 'pink' },
  ]
  const favorites = mergeFavorites({ family: { names: [], points }, personal: { names: [], points: [] } })
  const [blue, red, pink] = favorites.points.map((p) => symbolStyle(p.icon))
  assert.deepEqual(blue, symbolStyle('ozon'))
  assert.equal(pink.background, symbolStyle('wb').background)
  assert.equal(red.path, symbolStyle('sport').path)
  assert.equal(pink.path, symbolStyle('gift').path)
  assert.equal(favorites.greenSpaces, true)
})

test('Green favorites include named parks and one pin per nearby alley, independently of store priorities', () => {
  const point = (name, kind) => ({
    properties: { name, class: kind },
    geometry: { type: 'Point', coordinates: [30, 60] },
  })
  const road = (name, x) => ({
    properties: { name, class: 'service' },
    geometry: {
      type: 'LineString',
      coordinates: [
        [x, 60],
        [x + 0.002, 60],
      ],
    },
  })
  assert.equal(alleyPoint(road('Улица Мира', 30)), null)
  const sources = {
    poi: [point('Сквер Мира', 'park'), point('Буше', 'cafe'), point('Столички', 'pharmacy')],
    transportation_name: [road('Зелёная аллея', 30), road('Зелёная аллея', 30.001)],
  }
  const map = {
    getZoom: () => 15,
    getCenter: () => ({ lng: 30, lat: 60 }),
    getSource: () => ({ setData() {} }),
    setFilter() {},
    isSourceLoaded: () => true,
    on() {},
    off() {},
    querySourceFeatures: (_, opt) => sources[opt.sourceLayer],
  }
  for (const greenSpaces of [true, false]) {
    let result
    const layer = priorities(
      map,
      { names: new Set(['буше']), points: [], greenSpaces },
      (points) => (result = points),
    )
    layer.stop()
    assert.deepEqual(
      result.map((p) => p.icon),
      greenSpaces ? ['park', 'coffee', 'med', 'park'] : ['coffee', 'med'],
    )
    if (greenSpaces) {
      const p = result.find((p) => p.alley)
      assert.equal(p.preset, 'walk')
      assert.ok(Math.abs(p.lng - 30.001) < 0.00001)
    }
  }
})
