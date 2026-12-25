import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fixture, server } from './rust-app.js'
import { account } from './legacy/db.js'
import { createMission } from './legacy/missions.js'

const source = readFileSync(new URL('../scriptable/Sidequest.js', import.meta.url), 'utf8')
const AsyncFunction = (async () => {}).constructor
const host = 'https://test.example.org:8443'

// Run the actual standalone script with Scriptable's UI and storage replaced by test doubles.
function phone(load) {
  const store = new Map()
  const ui = { texts: [], links: [], icons: [], fields: [host, 'one', 'test-login'], action: 0 }
  class Stack {
    addStack() { return new Stack() }
    addSpacer() {}
    setPadding() {}
    centerAlignContent() {}
    layoutVertically() {}
    addText(value) { ui.texts.push(value); return {} }
    addImage(image) { ui.icons.push(image); return {} }
    set url(value) { ui.links.push(value) }
    presentMedium() {}
  }
  const context = {
    Alert: class {
      addTextField() {}
      addSecureTextField() {}
      addAction() {}
      addDestructiveAction() {}
      addCancelAction() {}
      textFieldValue(i) { return ui.fields[i] }
      presentAlert() { ui.message = this.message; return ui.action }
    },
    Keychain: { contains: k => store.has(k), get: k => store.get(k),
      set: (k, v) => store.set(k, v), remove: k => store.delete(k) },
    Request: class {
      constructor(url) { this.url = url }
      loadString() { return load(this) }
    },
    Script: { setWidget(widget) { ui.widget = widget }, complete() {} },
    URLScheme: { forRunningScript: () => 'scriptable:///run/Sidequest' },
    Color: class {}, Size: class {}, ListWidget: Stack,
    SFSymbol: { named: image => ({ image }) }, Font: { systemFont() {}, boldSystemFont() {} },
  }
  const run = new AsyncFunction(...Object.keys(context), 'config', source)
  return Object.assign(ui, { store, async run(family) {
    ui.texts = []; ui.links = []; ui.icons = []
    await run(...Object.values(context), { runsInWidget: !!family, widgetFamily: family })
  } })
}

test('Scriptable signs in to Rust, follows account changes and revokes its own session', async t => {
  const db = fixture()
  t.after(() => db.close())
  await account(db, 'one', 'Саша', 'test-login')
  await account(db, 'two', 'Катя', 'test-other')
  createMission(db, 2, { type: 'gift', assignee: 1, title: 'Подарок', note: 'Личные подробности' })
  createMission(db, 1, { type: 'date', assignee: 2, title: 'Вместе в кино', together: true, due: Date.now() + 3600000 })
  createMission(db, 1, { type: 'walk', assignee: 2, title: 'Чужое' })
  const api = await server(db, { publicUrl: host })
  t.after(() => api.close())
  const app = phone(async req => {
    assert.equal(req.onRedirect(), null)
    assert.ok(req.url.startsWith(host + '/api/'))
    const res = await fetch(req.url.replace(host, api.url), {
      headers: req.headers, method: req.method, body: req.body,
    })
    const cookies = res.headers.getSetCookie().map(line => {
      const [name, value] = line.split(';')[0].split('=')
      return { name, value }
    })
    req.response = { statusCode: res.status, cookies }
    return res.text()
  })
  await app.run('medium')
  assert.deepEqual(app.links, ['scriptable:///run/Sidequest'])
  await app.run()
  const saved = [...app.store.values()][0]
  assert.doesNotMatch(saved, /test-login|Личные подробности|Чужое/)
  assert.match(JSON.parse(saved).cookie, /^__Host-sidequest=/)
  await app.run('medium')
  assert.deepEqual(app.links, [host + '/', host + '/?mission=2', host + '/?mission=1'])
  assert.ok(app.texts.includes('Миссии · 2'))
  db.exec("UPDATE missions SET status='done',finished=1 WHERE id=2")
  await app.run('small')
  assert.equal(app.links.at(-1), host + '/?mission=1')
  assert.ok(app.texts.includes('Миссии · 1'))
  db.exec('DELETE FROM sessions')
  await app.run('large')
  assert.equal(app.store.size, 0)
  assert.ok(app.texts.includes('Войти в Sidequest'))
  await app.run()
  app.action = 1
  await app.run()
  assert.equal(app.store.size, 0)
  assert.equal(db.prepare('SELECT count(*) n FROM sessions').get().n, 0)
})

test('Scriptable shows the cached six nearest missions in the server zone when offline', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2030-01-02T20:45:00Z') })
  let offline = false
  const app = phone(req => {
    if (offline) throw Error('No network')
    req.response = { statusCode: 200, cookies: [{ name: 'sidequest', value: 'sample' }] }
    const missions = Array.from({ length: 8 }, (_, i) => ({
      id: i + 1, title: 'Заказ ' + i, status: 'taken', assignee: 1, type: 'parcel',
      inside: { label: 'Кухня' }, due: Date.parse('2030-01-02T21:15:00Z'),
    }))
    return JSON.stringify({ user: 1, timeZone: 'Europe/Moscow', missions })
  })
  await app.run()
  offline = true
  await app.run('large')
  assert.ok(app.texts.includes('Миссии · 8'))
  assert.ok(app.icons.includes('wifi.slash'))
  assert.ok(app.texts.some(line => line.includes('Завтра 00:15 · Кухня')))
  assert.equal(app.links.filter(url => url.includes('?mission=')).length, 6)
  assert.ok(app.texts.some(line => line.startsWith('Ещё 2')))
})

test('Scriptable refuses to send credentials to an insecure origin or one with a path', async () => {
  let requests = 0
  const app = phone(() => { requests++ })
  for (const address of ['http://example.org', host + '/mcp', 'https://name@example.org']) {
    app.fields[0] = address
    await app.run()
    assert.match(app.message, /HTTPS/)
  }
  assert.equal(requests, 0)
})
