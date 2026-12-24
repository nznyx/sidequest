import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from '../server/app.js'
import { openDB } from '../server/db.js'
import { seed } from '../server/demo.js'
import { restoreGeometry, updateGeometry } from '../server/geometry-file.js'
import { layout, saveLayout } from '../server/settings.js'
import { furniture, normalizePlan } from '../server/plan.js'
import { fitsRoom, openings, roomCenter, side } from '../server/geometry.js'
import { floorParts, pickPart } from '../src/interior.js'
import { modelHeight } from '../src/furniture.js'

function sample() {
  const passage = { type: 'passage', edge: 1, offset: 1, width: 1 }
  const objects = [
    { id: 'base', type: 'table', name: 'Стол', x: 0.1, y: 0.1, w: 1.5, h: 1 },
    {
      id: 'device',
      type: 'printer3d',
      name: 'Принтер',
      x: 0.45,
      y: 0.15,
      w: 0.5,
      h: 0.55,
      z: 0.75,
      rotation: 90,
      finish: '#17394a',
    },
  ]
  const rooms = [
    {
      id: 'a',
      name: 'Мастерская',
      color: 1,
      x: 0,
      y: 0,
      w: 4,
      h: 3,
      outline: [
        [0, 0],
        [4, 0],
        [0, 3],
      ],
      openings: [passage],
      objects,
    },
    {
      id: 'b',
      name: 'Постирочная',
      color: 0,
      x: 0,
      y: 0,
      w: 4,
      h: 3,
      outline: [
        [4, 0],
        [4, 3],
        [0, 3],
      ],
      objects: [{ id: 'laundry', type: 'washer', name: 'Машина', x: 3, y: 2, w: 0.6, h: 0.65 }],
    },
  ]
  return {
    schema: 1,
    home: { name: 'Общий дом', lat: 60, lng: 30, address: 'Пример' },
    east: 3,
    north: -6,
    angle: 73.5,
    floorHeight: 3.2,
    floors: [{ level: 6, rooms }],
  }
}

test('Legacy doors become unobstructed passages, including on previously saved floors', () => {
  const legacy = sample()
  const floor = legacy.floors[0]
  Object.assign(floor.rooms[0].openings[0], { type: 'door', hinge: 'end', swing: -90 })
  assert.deepEqual(normalizePlan(legacy), sample())
  for (const editing of [false, true]) {
    const parts = floorParts(floor, legacy.floorHeight, editing)
    assert.equal(
      parts.some((p) => ['door', 'jamb', 'handle'].includes(p.kind)),
      false,
    )
    for (const p of [
      [2.8, 0.9],
      [1.8, 0.4],
    ])
      assert.equal(pickPart(parts, p, p)?.kind, 'floor')
  }
})

test('Two rooms share a diagonal wall with an open passage cut through both sides', () => {
  const input = sample()
  const plan = normalizePlan(input)
  assert.deepEqual(plan, input)
  const [floor] = plan.floors
  const [hole] = openings(floor.rooms)
  assert.ok(Math.hypot(hole.start[0] - 3.2, hole.start[1] - 0.6) < 1e-6)
  assert.ok(Math.hypot(hole.end[0] - 2.4, hole.end[1] - 1.2) < 1e-6)
  const parts = floorParts(floor, plan.floorHeight)
  const wallAt = (p) => parts.some((part) => part.kind === 'wall' && side(part.ring, p) >= 0)
  assert.equal(wallAt([2.8, 0.9]), false)
  assert.equal(wallAt([3.6, 0.3]), true)
  assert.equal(wallAt([1.6, 1.8]), true)
  for (const room of floor.rooms) assert.equal(side(room.outline, roomCenter(room)), 1)
  for (const id of ['device', 'laundry']) assert.ok(parts.filter((p) => p.object?.id === id).length > 5)
  assert.equal(pickPart(parts, [0.65, 0.39], [0.65, 0.39]).object.id, 'device')
  assert.equal(pickPart(parts, [1.34, 0.39], [1.34, 0.39]).object.id, 'base')
})

test('Selection at an oblique angle includes a vertical front face above the floor', () => {
  const slab = {
    base: 0,
    top: 0.2,
    ring: [
      [0, 0],
      [4, 0],
      [4, 3],
      [0, 3],
    ],
  }
  const desk = {
    base: 0.2,
    top: 1.2,
    ring: [
      [1, 1],
      [2, 1],
      [2, 1.5],
      [1, 1.5],
    ],
  }
  assert.equal(pickPart([desk, slab], [1.5, 2], [1.5, 1]), desk)
  assert.equal(pickPart([slab, desk], [1.5, 2], [1.5, 2]), slab)
  assert.equal(pickPart([desk, slab], [4.5, 2], [4.5, 2]), null)
})

test('A notch cannot be bridged by an object even when all its corners fit', () => {
  const room = {
    w: 4,
    h: 4,
    outline: [
      [0, 0],
      [4, 0],
      [4, 4],
      [3, 4],
      [3, 1],
      [2, 1],
      [2, 4],
      [0, 4],
    ],
  }
  assert.equal(fitsRoom(room, { x: 1, y: 0.4, w: 2.5, h: 0.6 }), true)
  assert.equal(fitsRoom(room, { x: 1, y: 0.4, w: 2.5, h: 3 }), false)
  assert.equal(side(room.outline, roomCenter(room)), 1)
})

test('Intersecting contours, overlapping openings and misplaced objects are rejected', () => {
  for (const change of [
    (a, b) => {
      b.outline = [
        [4, 0],
        [4, 3],
        [0, 3],
        [1, 1],
      ]
    },
    (a) => {
      a.outline = [
        [0, 0],
        [4, 3],
        [4, 0],
        [0, 3],
      ]
    },
    (a, b) => {
      b.outline = a.outline.slice().reverse()
    },
    (a) => {
      a.openings[0].edge = 3
    },
    (a) => {
      a.openings[0].width = 4.2
    },
    (a) => {
      a.openings[0].type = 'arch'
    },
    (a, b) => {
      b.openings = [{ type: 'window', edge: 2, width: 1.5, offset: 2 }]
    },
    (a) => {
      a.objects[1].x = 3.2
    },
    (a) => {
      a.objects[1].rotation = 17
    },
    (a) => {
      a.objects[1].z = 4
    },
  ]) {
    const plan = sample()
    change(...plan.floors[0].rooms)
    assert.throws(() => normalizePlan(plan), { status: 400 })
  }
})

test('Each type and quarter-turn produces finite solids inside its footprint and storey', () => {
  for (const type of Object.keys(furniture))
    for (const rotation of [0, 90, 180, 270]) {
      const object = { id: 'thing', type, rotation, x: 1, y: 0.3, w: 0.9, h: 0.7, z: 0.42 }
      const room = { id: 'sample', x: 2, y: 4, w: 3, h: 3, objects: [object], color: 0 }
      const parts = floorParts({ rooms: [room] }, 3, true).filter((p) => p.object === object)
      assert.ok(parts.length > 0, type)
      for (const p of parts) {
        assert.ok(p.top > p.base && p.base >= 0.6 - 1e-6 && p.top <= 3, type)
        // A second object may rest on this surface. A chair is measured at its seat.
        if (type !== 'chair') assert.ok(p.top <= 0.6 + modelHeight(object, 3) + 1e-6, type)
        for (const [x, y] of p.ring) {
          assert.ok(x >= 3 - 1e-6 && x <= 3.9 + 1e-6 && y >= 4.3 - 1e-6 && y <= 5 + 1e-6, type)
        }
      }
    }
})

function storage(t) {
  const root = mkdtempSync(join(tmpdir(), 'sidequest-test-'))
  const db = openDB(':memory:')
  t.after(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  return { db, root, file: join(root, 'geometry', 'home.json') }
}

test('One upload sets an unmarked home, persists outside the web root and restores in a new demo', async (t) => {
  const { db, root, file } = storage(t)
  db.exec("INSERT INTO users(login,name,password) VALUES ('first','User','')")
  const server = app(db, { demo: true, geometryFile: file })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const url = 'http://127.0.0.1:' + server.address().port
  const post = (path, body) =>
    fetch(url + '/api/' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-sidequest': '1' },
      body: JSON.stringify(body),
    })
  const plan = sample()
  const saved = await post('layout', {
    version: 0,
    previousHome: null,
    plan: { ...plan, photo: 'not stored' },
  })
  assert.equal(saved.status, 200)
  const data = await saved.json()
  assert.deepEqual(data.places.home, plan.home)
  assert.deepEqual({ ...data.layout.plan, home: data.places.home }, plan)
  const read = () => JSON.parse(readFileSync(file, 'utf8'))
  assert.deepEqual(read(), plan)
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.equal((await fetch(url + '/data/geometry/home.json')).status, 404)
  const demo = openDB(':memory:')
  t.after(() => demo.close())
  seed(demo)
  restoreGeometry(demo, file)
  assert.deepEqual(
    {
      ...layout(demo).plan,
      home: JSON.parse(demo.prepare("SELECT place FROM places WHERE slot='home'").get().place),
    },
    plan,
  )
  assert.equal(layout(demo, 1).plan.floors[0].level, 3)
  const moved = { ...plan.home, lat: 59 }
  assert.equal((await post('places', { slot: 'home', place: moved })).status, 200)
  assert.deepEqual(read(), { ...plan, home: moved })
  assert.equal((await post('layout', { version: 0, plan })).status, 409)
  assert.equal((await post('layout', { version: 1, plan, previousHome: plan.home })).status, 409)
  assert.equal((await post('layout', { version: 1, plan: { ...plan, angle: 800 } })).status, 400)
  assert.deepEqual(read().home, moved)
  assert.deepEqual(readdirSync(join(root, 'geometry')), ['home.json'])
  assert.equal((await post('places', { slot: 'home', place: null })).status, 200)
  assert.equal(existsSync(file), false)
  assert.equal((await post('places', { slot: 'home', place: plan.home })).status, 200)
  assert.deepEqual(read(), plan)
})

test('A directory write failure rolls back both the pin and the new revision', (t) => {
  const { db, root, file } = storage(t)
  writeFileSync(join(root, 'geometry'), 'busy')
  assert.throws(() => updateGeometry(db, file, () => saveLayout(db, { version: 0, plan: sample() })), {
    status: 500,
  })
  assert.equal(layout(db).version, 0)
  assert.equal(db.prepare("SELECT * FROM places WHERE slot='home'").get(), undefined)
})
