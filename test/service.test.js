import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHmac } from 'node:crypto'
import { account, openDB } from '../server/db.js'
import { app } from '../server/app.js'
import { saveNotifications } from '../server/settings.js'
import { createMission, editMission, changeMission, listMissions, frequent } from '../server/missions.js'
import { botToken, telegramId, notify } from '../server/telegram.js'

const now = Date.UTC(2026, 0, 1, 7)
const minute = 60000
const task = { type: 'coffee', title: 'Раф', assignee: 2, place: { name: 'Цех85', lat: 59.934, lng: 30.326 } }
const token = 'test:local'
function signedData(date = Date.now(), id = 123456789) {
  const user = JSON.stringify({ id, first_name: 'Аня' })
  const auth_date = String(Math.floor(date / 1000))
  const key = createHmac('sha256', 'WebAppData').update(token).digest()
  const hash = createHmac('sha256', key)
    .update('auth_date=' + auth_date + '\nquery_id=abc\nuser=' + user)
    .digest('hex')
  return new URLSearchParams({ user, auth_date, hash, query_id: 'abc' }).toString()
}
function family(db) {
  db.exec("INSERT INTO users(login,name,password,telegram) VALUES ('a','Саша','',77), ('b','Катя','',88)")
  return db
}

async function service(t) {
  const db = openDB(':memory:')
  const sent = []
  const server = app(db, { token, send: async (...args) => sent.push(args) })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.close()
    db.close()
  })
  async function call(path, body, cookie = '', status = 200) {
    const r = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', 'x-sidequest': '1', cookie },
      body: body ? JSON.stringify(body) : undefined,
    })
    assert.equal(r.status, status, path)
    return { cookie: r.headers.get('set-cookie')?.split(';')[0], data: await r.json() }
  }
  return { db, call, sent }
}

test('Closed registration, 2 accounts, private sessions, permissions and Telegram binding', async (t) => {
  const { db, call, sent } = await service(t)
  const credentials = { login: 'x', password: 'test-password' }
  assert.equal((await call('state')).data, null)
  await call('register', credentials, '', 401)
  await call('login', { user: 1 }, '', 400)
  await account(db, 'x', 'Коля', credentials.password)
  await account(db, 'y', 'Рита', 'test-other')
  await assert.rejects(account(db, 'z', 'Женя', 'test-3rd'), /два аккаунта/)
  await call('login', { ...credentials, password: 'wrong' }, '', 401)
  const { cookie: a, data } = await call('login', credentials)
  const { cookie: b } = await call('login', { login: 'y', password: 'test-other' })
  assert.equal(data.demo, false)
  await call('login', { user: 2, demo: true }, a, 400)
  await call('login', { login: 'y', password: '' }, a, 401)
  assert.equal((await call('state', null, a)).data.user, 1)
  await call('telegram', { data: signedData() }, '', 401)
  assert.equal(sent.length, 0)
  assert.equal(data.users.length, 2)
  assert.deepEqual(Object.keys(data.users[0]), ['id', 'name'])
  await call('missions', task, '', 401)
  await call('telegram', { data: signedData() }, a)
  assert.equal(sent[0][0], 123456789)
  await call('telegram', { data: signedData() }, b, 409)
  await call('telegram', { data: 'bad', chat_id: 100 }, b, 403)
  await call('places', { slot: 'home', place: task.place }, a)
  await call('places', { slot: 'work2', place: task.place }, a, 400)
  await call('places', { slot: 'work2', place: task.place }, b)
  assert.deepEqual((await call('state', null, a)).data.places, { home: task.place, work2: task.place })
  const m = (await call('missions', { ...task, author: 2 }, a)).data.missions[0]
  assert.equal(m.author, 1)
  await call('change', { ...m, action: 'take' }, a, 403)
  await call('change', { ...m, action: 'cancel' }, b, 403)
  assert.equal(m.status, 'taken')
  await call('edit', m, '', 401)
  const edited = (await call('edit', { ...m, author: 2, title: 'Исправлено', together: true }, b)).data
    .missions[0]
  assert.equal(edited.author, 1)
  assert.equal(edited.assignee, 2)
  assert.equal(edited.together, true)
  assert.equal(edited.title, 'Исправлено')
  await call('edit', m, a, 409)
  await call('edit', { ...edited, together: false, assignee: 1 }, a)
  const solo = (await call('state', null, b)).data.missions[0]
  await call('edit', { ...solo, title: 'Правка второго участника' }, b)
  assert.equal((await call('state', null, a)).data.missions[0].title, 'Правка второго участника')
  await call('change', { ...m, action: 'cancel' }, a, 409)
  assert.equal((await call('state', null, a)).data.missions[0].status, 'taken')
  await call('logout', {}, a)
  assert.equal((await call('state', null, a)).data, null)
  await account(db, 'y', 'y', 'changed!', true)
  assert.equal((await call('state', null, b)).data, null)
})

test('Shopping preserves optional items and cannot finish while an essential is missing', () => {
  const db = family(openDB(':memory:'))
  const id = createMission(db, 1, {
    ...task,
    type: 'shopping',
    items: [
      { name: 'Хлеб', done: true },
      { name: 'Груши', optional: true },
    ],
  })
  const finish = (version) => changeMission(db, 2, { id, version, action: 'finish' })
  assert.throws(() => finish(1), /обязательные/)
  changeMission(db, 2, { id, version: 1, action: 'toggle', index: 0 })
  assert.throws(() => finish(1), /изменилась/)
  finish(2)
  const [m] = listMissions(db)
  assert.equal(m.status, 'done')
  assert.equal(m.items[1].done, false)
  assert.equal(m.items[1].optional, true)
  assert.doesNotThrow(() => createMission(db, 1, { ...task, type: 'shopping', items: [] }))
  assert.throws(() => createMission(db, 1, { ...task, place: { ...task.place, lat: 99 } }))
  assert.throws(() => createMission(db, 1, { ...task, due: now - 1 }, now))
  db.close()
})

test('Suggestions belong to the author and distinguish branches, details and cancelled orders', () => {
  const db = family(openDB(':memory:'))
  const stamp = (extra = {}, action = 'finish') => {
    const id = createMission(db, 1, { ...task, ...extra })
    changeMission(db, action === 'finish' ? 2 : 1, { id, version: 1, action })
  }
  stamp()
  stamp({ place: { ...task.place, lng: 30.47 } })
  stamp({ note: 'С корицей' })
  stamp({}, 'cancel')
  assert.deepEqual(frequent(listMissions(db), 1), [])
  stamp()
  assert.equal(frequent(listMissions(db), 1)[0].count, 2)
  assert.deepEqual(frequent(listMissions(db), 2), [])
  db.close()
})

test('Web-only mode keeps logins and deadlines without queuing messages for a later bot restart', async (t) => {
  const db = openDB(':memory:')
  const credentials = { login: 'one', password: 'password-1' }
  await account(db, credentials.login, 'Саша', credentials.password)
  await account(db, 'two', 'Катя', 'password-2')
  db.exec('UPDATE users SET telegram=id')
  const env = { BOT_TOKEN: token, TELEGRAM_ENABLED: 'false' }
  assert.equal(botToken({ BOT_TOKEN: token }), token)
  assert.throws(() => botToken({ ...env, TELEGRAM_ENABLED: 'flase' }), /TELEGRAM_ENABLED/)
  const sent = []
  const send = async (...args) => sent.push(args)
  const server = app(db, { token: botToken(env), publicUrl: 'https://test.example.org', send })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.close()
    db.close()
  })
  const post = (path, body, cookie = '') =>
    fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
      method: 'POST',
      headers: { cookie, 'x-sidequest': '1', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const login = await post('login', credentials)
  const cookie = login.headers.get('set-cookie').split(';')[0]
  const state = await login.json()
  assert.equal(state.bot, false)
  assert.equal(state.connected, false)
  assert.doesNotMatch(login.headers.get('content-security-policy'), /telegram/)
  assert.equal((await post('telegram/webhook', {})).status, 404)
  assert.equal((await post('telegram', { unlink: true }, cookie)).status, 404)
  assert.equal(db.prepare('SELECT telegram FROM users WHERE id=1').get().telegram, 1)
  const due = Date.now() + 60 * minute
  const body = { ...task, due, together: true, lead: 10, preview: 'ignored' }
  const response = await post('missions', body, cookie)
  assert.equal(response.status, 200)
  const [mission] = (await response.json()).missions
  assert.equal(mission.due, due)
  assert.equal(mission.lead, null)
  assert.equal(mission.reminder, null)
  await notify(db, send, due - minute)
  assert.deepEqual(sent, [])
})

test('Telegram signature, freshness, wrong bot and tampered fields', () => {
  const data = signedData(now)
  assert.equal(telegramId(data, token, now), 123456789)
  assert.throws(() => telegramId(data.replace('abc', 'other'), token, now))
  assert.throws(() => telegramId(data, 'test:wrong', now))
  assert.throws(() => telegramId(data, token, now + 11 * minute))
})

test('Automatic assignment delivers one announcement and a single reminder across restart', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'sidequest-'))
  t.after(() => rmSync(folder, { recursive: true }))
  const file = join(folder, 'test.sqlite')
  let db = family(openDB(file))
  const id = createMission(db, 1, { ...task, due: now + 60 * minute, lead: 15 }, now)
  const out = []
  const send = async (...args) => out.push(args)
  await notify(db, send, now)
  assert.equal(out[0][0], 88)
  assert.match(out[0][1], /Новая миссия · Саша\nРаф\n\+\+♡  ·  До 1 янв.*11:00.*\nЦех85/)
  assert.equal(out[0][2], id)
  assert.equal(listMissions(db)[0].status, 'taken')
  assert.equal(listMissions(db)[0].id, id)
  db.close()
  db = openDB(file)
  await notify(db, send, now + 44 * minute)
  assert.equal(out.length, 1)
  await notify(db, send, now + 45 * minute)
  await notify(db, send, now + 46 * minute)
  assert.equal(out.length, 2)
  assert.match(out[1][1], /Скоро срок/)
  assert.match(out[1][1], /\+\+♡  ·  До 1 янв.*11:00/)
  db.close()
})

test('Short self mission gets a halfway reminder. No reminders for expired, done or cancelled missions', async () => {
  const db = family(openDB(':memory:'))
  const body = { ...task, due: now + 10 * minute, lead: 30 }
  createMission(db, 1, { ...body, assignee: 1 }, now)
  for (const action of ['cancel', 'finish']) {
    const id = createMission(db, 1, body, now)
    changeMission(db, action === 'finish' ? 2 : 1, { id, version: 1, action })
  }
  createMission(db, 1, { ...body, due: now + minute }, now)
  const out = []
  const send = async (...args) => out.push(args)
  await notify(db, send, now + 4 * minute)
  assert.equal(out.length, 0)
  await notify(db, send, now + 5 * minute)
  assert.equal(out.length, 1)
  assert.equal(out[0][0], 77)
  db.close()
})

test('Delivery failure is retried and does not block the other recipient', async (t) => {
  const db = family(openDB(':memory:'))
  createMission(db, 2, { ...task, assignee: 1 }, now)
  createMission(db, 1, task, now)
  const delivered = []
  const send = async (chat) => delivered.push(chat)
  t.mock.method(console, 'warn', () => {})
  await notify(
    db,
    async (chat) => {
      if (chat === 88) throw Error('offline')
      await send(chat)
    },
    now,
  )
  assert.deepEqual(delivered, [77])
  await notify(db, send, now + minute)
  await notify(db, send, now + 2 * minute)
  assert.deepEqual(delivered, [77, 88])
  db.close()
})

test('Telegram sends a Mini App button for the requested mission and reports API rejection', async (t) => {
  const { messenger } = await import('../server/telegram.js')
  const send = messenger(token, 'https://missions.example.org')
  const fake = t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true }))
  await send(77, 'Новая миссия', 32)
  const [url, request] = fake.mock.calls[0].arguments
  assert.equal(url, 'https://api.telegram.org/bot' + token + '/sendMessage')
  const payload = {
    chat_id: Number(request.body.get('chat_id')),
    reply_markup: JSON.parse(request.body.get('reply_markup')),
  }
  assert.equal(payload.chat_id, 77)
  assert.equal(
    payload.reply_markup.inline_keyboard[0][0].web_app.url,
    'https://missions.example.org/?mission=32',
  )
  fake.mock.mockImplementation(async () => Response.json({ ok: false }, { status: 403 }))
  await assert.rejects(send(88, 'test', 1), /Telegram/)
})

test('A shared outing keeps author warmth and reminds each participant once', async () => {
  const db = family(openDB(':memory:'))
  const together = {
    ...task,
    type: 'walk',
    title: 'Прогулка',
    warmth: 3,
    together: true,
    due: now + 60 * minute,
    lead: 30,
    items: [{ name: 'Взять воду' }],
  }
  assert.throws(() => createMission(db, 1, { ...together, assignee: 1 }, now), /второго участника/)
  const id = createMission(db, 1, together, now)
  const act = (user, version, action) => changeMission(db, user, { id, version, action, index: 0 })
  assert.throws(() => act(1, 1, 'heart'))
  assert.equal(listMissions(db)[0].warmth, 3)
  act(1, 1, 'toggle')
  const out = []
  const send = async (...args) => out.push(args)
  await notify(db, send, now)
  await notify(db, send, now + 29 * minute)
  assert.equal(out.length, 1)
  assert.equal(out[0][0], 88)
  assert.match(out[0][1], /Планы вдвоём/)
  await notify(db, send, now + 30 * minute)
  await notify(db, send, now + 31 * minute)
  assert.deepEqual(
    out
      .slice(1)
      .map((x) => x[0])
      .sort(),
    [77, 88],
  )
  assert.ok(out.slice(1).every((x) => x[1].includes('Скоро встреча')))
  assert.ok(out.every((x) => /\+\+\+♡  ·  Встреча · 1 янв.*11:00/.test(x[1])))
  act(2, 2, 'finish')
  assert.equal(listMissions(db)[0].status, 'done')
  db.close()
})

test('All categories can use the same mandatory and optional list, including non-shopping missions', () => {
  const db = family(openDB(':memory:'))
  for (const type of [
    'date',
    'walk',
    'food',
    'coffee',
    'shopping',
    'pharmacy',
    'parcel',
    'other',
    'workout',
    'gift',
  ]) {
    const id = createMission(db, 1, {
      ...task,
      type,
      items: [{ name: 'Взять с собой' }, { name: 'Если найдётся', optional: true }],
    })
    assert.throws(() => changeMission(db, 2, { id, action: 'finish', version: 1 }), /обязательные/)
    changeMission(db, 2, { id, action: 'toggle', index: 0, version: 1 })
    changeMission(db, 2, { id, action: 'finish', version: 2 })
  }
  assert.equal(listMissions(db).filter((m) => m.finished).length, 10)
  db.close()
})

test('Attachments require a session and participation, stay out of JSON and Telegram and expire with the task', async (t) => {
  const db = openDB(':memory:')
  await account(db, 'one', 'Аня', 'password-a')
  await account(db, 'two', 'Саша', 'password-b')
  db.exec('UPDATE users SET telegram=id')
  const server = app(db, { token, publicUrl: 'https://test.example.org' })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.close()
    db.close()
  })
  const request = (path, cookie = '', body) =>
    fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, 'X-Sidequest': '1', 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
  const login = async (login, password) => {
    const res = await request('login', '', { login, password })
    const raw = res.headers.get('set-cookie')
    for (const text of ['__Host-sidequest=', 'Secure', 'HttpOnly', 'Partitioned', 'Path=/'])
      assert.ok(raw.includes(text))
    return raw.split(';')[0]
  }
  const a = await login('one', 'password-a'),
    b = await login('two', 'password-b')
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const mission = { ...task, type: 'parcel', title: 'Забрать заказ', photo: png }
  assert.equal((await request('missions', a, { ...mission, photo: 'not an image' })).status, 400)
  const corrupt = Buffer.from(png, 'base64')
  corrupt[45] ^= 1
  assert.equal((await request('missions', a, { ...mission, photo: corrupt.toString('base64') })).status, 400)
  assert.equal((await request('missions', a, { ...mission, photo: 'A'.repeat(2_800_000) })).status, 413)
  assert.equal(listMissions(db).length, 0)
  const res = await request('missions', a, mission)
  const data = await res.json()
  assert.ok(!JSON.stringify(data).includes(png))
  const { id, photo } = data.missions[0]
  assert.ok(photo)
  const path = 'photos/' + id
  for (const c of ['', 'sidequest_demo=' + '0'.repeat(64)]) assert.equal((await request(path, c)).status, 401)
  for (const c of [a, b]) {
    const image = await request(path, c)
    assert.equal(image.headers.get('cache-control'), 'no-store')
    assert.equal(image.headers.get('content-type'), 'image/png')
    assert.equal(Buffer.from(await image.arrayBuffer()).toString('base64'), png)
  }
  const out = []
  await notify(db, async (...args) => out.push(args))
  assert.equal(out.length, 1)
  assert.ok(!JSON.stringify(out).includes(png))
  assert.equal((await request('photo', b, { id, version: 1, photo: null })).status, 200)
  assert.equal((await request('photo', a, { id, version: 1, photo: null })).status, 409)
  assert.equal((await request(path, b)).status, 404)
  assert.equal((await request('photo', a, { id, version: 2, photo: png })).status, 200)
  assert.equal((await request('change', b, { id, version: 3, action: 'finish' })).status, 200)
  assert.equal((await request(path, a)).status, 404)
  assert.equal((await request('photo', a, { id, version: 4, photo: png })).status, 409)
  const own = await (await request('missions', a, { ...mission, assignee: 1 })).json()
  const personal = own.missions[0].id
  assert.equal((await request('photos/' + personal, b)).status, 404)
  const hidden = (await (await request('state', b)).json()).missions[0]
  assert.equal(hidden.photo, false)
  assert.equal(hidden.assigneeLocked, true)
  assert.equal((await request('edit', b, { ...hidden, assignee: 2, assigneeLocked: false })).status, 403)
  assert.equal((await request('photo', b, { id: personal, version: 1, photo: null })).status, 409)
  assert.equal((await request('change', a, { id: personal, version: 1, action: 'cancel' })).status, 200)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM photos').get().n, 0)
})

test('First Telegram login needs a password, later launches need fresh signed data for the same user', async (t) => {
  const { db, call } = await service(t)
  const credentials = { login: 'one', password: 'password-1' }
  const other = { login: 'two', password: 'password-2' }
  await account(db, 'one', 'Саша', credentials.password)
  await account(db, 'two', 'Катя', other.password)
  const telegram = signedData()
  assert.equal((await call('login', { telegram })).data, null)
  await call('login', { telegram: signedData(Date.now() - 11 * minute) }, '', 403)
  await call('login', { telegram: telegram.replace('abc', 'changed') }, '', 403)
  await call('login', { ...credentials, password: 'wrong', telegram }, '', 401)
  assert.equal((await call('login', { telegram })).data, null)
  const first = await call('login', { ...credentials, telegram })
  assert.equal(first.data.connected, true)
  assert.deepEqual(first.data.notifications, { missions: true, reminders: true })
  const prefs = { missions: false, reminders: true }
  await call('notifications', { ...prefs, reminders: 'false' }, first.cookie, 400)
  await call('notifications', prefs, first.cookie)
  await call('login', { telegram }, '', 403)
  await call('login', { ...other, telegram }, '', 409)
  await call('login', { ...credentials, telegram: signedData(Date.now(), 55) }, '', 409)
  const second = await call('login', { telegram: signedData(Date.now() - 3000) })
  assert.notEqual(first.cookie, second.cookie)
  assert.equal(second.data.user, 1)
  assert.deepEqual(second.data.notifications, prefs)
  const partner = await call('login', other)
  assert.deepEqual(partner.data.notifications, { missions: true, reminders: true })
  assert.equal((await call('login', { telegram: signedData(Date.now(), 55) }, partner.cookie)).data, null)
  assert.equal((await call('state', null, partner.cookie)).data, null)
  await call('telegram', { unlink: true }, first.cookie)
  assert.equal((await call('state', null, second.cookie)).data, null)
  assert.equal((await call('login', { telegram: signedData(Date.now() - 4000) })).data, null)
  assert.equal((await call('state', null, first.cookie)).data.connected, false)
})

test('Independent switches filter announcements and both sides of shared reminders without catch-up', async () => {
  const db = family(openDB(':memory:'))
  const sendLog = []
  const send = async (id, text) => sendLog.push([id, text.split('\n')[0]])
  saveNotifications(db, 2, { missions: false, reminders: true }, now)
  saveNotifications(db, 1, { missions: true, reminders: false }, now)
  const shared = { ...task, together: true, due: now + 60 * minute, lead: 15 }
  createMission(db, 1, shared, now)
  createMission(db, 2, { ...task, assignee: 1, due: shared.due, lead: 15 }, now)
  await notify(db, send, now)
  assert.deepEqual(sendLog, [[77, 'Новая миссия · Катя']])
  await notify(db, send, now + 45 * minute)
  assert.deepEqual(sendLog.slice(1), [[88, 'Скоро встреча']])
  for (const id of [1, 2]) saveNotifications(db, id, { missions: true, reminders: true }, now + 46 * minute)
  await notify(db, send, now + 47 * minute)
  assert.equal(sendLog.length, 2)
  db.close()
})

test('Editing preserves completed entries and attachments, rejects stale changes and reschedules only once', async () => {
  const db = family(openDB(':memory:'))
  const out = []
  const send = async (...msg) => out.push(msg)
  const id = createMission(
    db,
    1,
    { ...task, items: [{ name: 'Хлеб' }], due: now + 60 * minute, lead: 15 },
    now,
  )
  db.prepare("UPDATE missions SET status='new' WHERE id=?").run(id)
  db.prepare("INSERT INTO documents(mission,name,content) VALUES (?,'test',x'12')").run(id)
  assert.equal(listMissions(db)[0].status, 'taken')
  changeMission(db, 2, { id, version: 1, action: 'toggle', index: 0 })
  await notify(db, send, now)
  const change = {
    ...task,
    id,
    version: 2,
    title: 'Латте',
    due: now + 90 * minute,
    lead: 15,
    items: [
      { name: 'Молоко', done: true },
      { name: 'Хлеб', original: 0 },
    ],
  }
  assert.throws(() => editMission(db, 1, { ...change, version: 1 }, now), /изменилась/)
  assert.throws(() => editMission(db, 1, { ...change, preview: 'invalid' }, now))
  assert.equal(listMissions(db)[0].title, task.title)
  editMission(db, 1, change, now)
  const [m] = listMissions(db)
  assert.equal(m.version, 3)
  assert.deepEqual(
    m.items.map((item) => item.done),
    [false, true],
  )
  assert.equal(m.documents[0].name, 'test')
  await notify(db, send, now + 45 * minute)
  assert.equal(out.length, 1)
  await notify(db, send, now + 75 * minute)
  assert.match(out[1][1], /Латте/)
  editMission(db, 1, { ...change, version: 3, note: 'Исправлено' }, now + 76 * minute)
  await notify(db, send, now + 85 * minute)
  assert.equal(out.length, 2)
  changeMission(db, 1, { id, version: 4, action: 'cancel' })
  assert.throws(() => editMission(db, 1, { ...change, version: 5 }, now), /изменилась/)
  db.close()
})

test('Pending edits survive restart and a missing Telegram message is never reposted', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'sidequest-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const file = join(folder, 'test.sqlite')
  const db = family(openDB(file))
  const { messenger } = await import('../server/telegram.js')
  const send = messenger(token, 'https://missions.example.org')
  const fake = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ ok: true, result: { message_id: 123 } }),
  )
  const id = createMission(db, 1, task, now)
  await notify(db, send, now)
  editMission(db, 1, { ...task, id, version: 1, title: 'Новый кофе' }, now)
  db.close()
  const restored = openDB(file)
  t.after(() => restored.close())
  await notify(restored, send, now)
  assert.equal(fake.mock.calls[1].arguments[1].body.get('message_id'), '123')
  assert.match(fake.mock.calls[1].arguments[1].body.get('text'), /Новый кофе/)
  fake.mock.mockImplementation(async () =>
    Response.json({ ok: false, description: 'Bad Request: message to edit not found' }, { status: 400 }),
  )
  editMission(restored, 1, { ...task, id, version: 2 }, now)
  await notify(restored, send, now)
  await notify(restored, send, now + minute)
  editMission(restored, 1, { ...task, id, version: 3, title: 'Ещё кофе' }, now + minute)
  await notify(restored, send, now + minute)
  assert.deepEqual(
    fake.mock.calls.map((c) => c.arguments[0].split('/').pop()),
    ['sendMessage', 'editMessageText', 'editMessageText'],
  )
})

test('Completion edits an old announcement with the latest title and retries after restart', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'sidequest-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const file = join(folder, 'test.sqlite')
  const before = family(openDB(file))
  before.exec(`CREATE TRIGGER forget_announcement AFTER UPDATE OF finished,assignee ON missions
    WHEN NEW.finished IS NOT NULL OR OLD.assignee<>NEW.assignee BEGIN
      DELETE FROM telegram_messages WHERE mission=NEW.id;
    END;`)
  const id = createMission(before, 1, task, now)
  const { messenger } = await import('../server/telegram.js')
  const send = messenger(token, 'https://missions.example.org')
  const fake = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ ok: true, result: { message_id: 120 } }),
  )
  await notify(before, send, now)
  before.close()
  const db = openDB(file)
  const later = now + 72 * 60 * minute
  const title = 'Раф с корицей'
  editMission(db, 1, { ...task, id, version: 1, title }, later)
  changeMission(db, 2, { id, version: 2, action: 'finish' })
  t.mock.method(console, 'warn', () => {})
  fake.mock.mockImplementationOnce(async () => Response.json({ ok: false }, { status: 503 }))
  await notify(db, send, later)
  assert.equal(listMissions(db)[0].status, 'done')
  db.close()
  const restored = openDB(file)
  t.after(() => restored.close())
  await notify(restored, send, later + minute)
  await notify(restored, send, later + 2 * minute)
  assert.deepEqual(
    fake.mock.calls.map((c) => c.arguments[0].split('/').pop()),
    ['sendMessage', 'editMessageText', 'editMessageText'],
  )
  for (const call of fake.mock.calls.slice(1)) {
    const form = call.arguments[1].body
    assert.equal(form.get('chat_id'), '88')
    assert.equal(form.get('message_id'), '120')
    assert.deepEqual(JSON.parse(form.get('reply_markup')).inline_keyboard, [
      JSON.parse(fake.mock.calls[0].arguments[1].body.get('reply_markup')).inline_keyboard[0],
    ])
    assert.equal(form.has('caption_entities'), false)
    assert.match(form.get('text'), /^✓ Выполнено\nРаф с корицей\n/)
    assert.deepEqual(JSON.parse(form.get('entities')), [
      { type: 'strikethrough', offset: '✓ Выполнено\n'.length, length: title.length },
    ])
  }
  assert.equal(restored.prepare('SELECT count(*) n FROM telegram_messages').get().n, 0)
})
