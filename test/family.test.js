import test from 'node:test'
import assert from 'node:assert/strict'
import { openDB, account } from '../server/db.js'
import { app } from '../server/app.js'
import { createMission, editMission, changeMission, listMissions } from '../server/missions.js'
import { favorites, saveFavorites, saveLayout, layout } from '../server/settings.js'
import { normalizePlan } from '../server/plan.js'
import { messenger, notify, telegramUpdates } from '../server/telegram.js'
import example from '../server/example.json' with { type: 'json' }

const wb = { name: 'Wildberries', lat: 59.9267308, lng: 30.4133256 }
const task = { title: 'Две коробки', assignee: 2, type: 'parcel', place: wb, warmth: 3 }
const inside = { version: 1, level: 3, room: 'kitchen', object: 'sink' }
function family(t) {
  const db = openDB(':memory:')
  db.exec(
    "INSERT INTO users(login,name,password,telegram) VALUES ('first','Макс','',22),('second','Аня','',33)",
  )
  t.after(() => db.close())
  return db
}

test('Personal priorities are scoped by the session, family changes use optimistic locking', (t) => {
  const db = family(t)
  const { family: initial } = favorites(db, 1)
  assert.equal(initial.names.length, 23)
  assert.deepEqual(
    initial.points.map((p) => [p.name, p.lat, p.lng]),
    [
      ['Ozon', 59.92704, 30.4141957],
      ['Wildberries', wb.lat, wb.lng],
    ],
  )
  saveFavorites(db, 1, {
    scope: 'personal',
    owner: 2,
    version: 0,
    names: ['Парк'],
    greenSpaces: false,
    points: [{ ...wb, preset: 'workout', id: 'manual', color: 'violet' }],
  })
  assert.equal(favorites(db, 1).personal.points[0].name, wb.name)
  const personal = favorites(db, 1).personal
  assert.equal(personal.points[0].color, 'violet')
  assert.equal(personal.greenSpaces, false)
  assert.equal(favorites(db, 2).personal.greenSpaces, undefined)
  assert.throws(() =>
    saveFavorites(db, 1, {
      scope: 'personal',
      ...personal,
      points: [{ ...personal.points[0], color: 'invalid' }],
    }),
  )
  assert.equal(favorites(db, 2).personal.points.length, 0)
  assert.equal(favorites(db, 2).personal.names.length, 0)
  saveFavorites(db, 2, { ...initial, scope: 'family', names: [], points: [] })
  assert.deepEqual(favorites(db, 1).family, { version: 1, names: [], points: [] })
  assert.throws(() => saveFavorites(db, 1, { scope: 'family', ...initial }), { status: 409 })
  assert.throws(
    () =>
      saveFavorites(db, 1, {
        ...initial,
        scope: 'personal',
        version: 1,
        points: [{ ...initial.points[0], lat: 91 }],
      }),
    { status: 400 },
  )
  assert.throws(
    () =>
      saveFavorites(db, 1, {
        ...initial,
        scope: 'family',
        version: 1,
        points: [initial.points[0], initial.points[0]],
      }),
    { status: 400 },
  )
})

test('Indoor missions resolve the saved room and keep its revision when the floor changes', (t) => {
  const db = family(t)
  assert.throws(() => saveLayout(db, { version: 0, plan: example }), /отметьте дом/)
  db.prepare("INSERT INTO places VALUES('home',?)").run(JSON.stringify(wb))
  saveLayout(db, { version: 0, plan: example })
  const base = { ...task, title: 'Помыть посуду', place: null, inside: { ...inside, label: 'Неверное имя' } }
  const id = createMission(db, 1, base)
  assert.equal(listMissions(db)[0].inside.label, 'Кухня · Раковина')
  assert.equal(listMissions(db)[0].place, null)
  for (const entry of [{ level: 1 }, { room: 'unknown' }, { object: 'bed' }, { version: 2 }]) {
    assert.throws(() => createMission(db, 1, { ...base, inside: { ...inside, ...entry } }))
  }
  assert.throws(() => createMission(db, 1, { ...base, place: wb }), /комнату или точку/)
  const revised = structuredClone(example)
  revised.floors[0].rooms[0].name = 'Столовая'
  saveLayout(db, { version: 1, plan: revised })
  assert.throws(() => saveLayout(db, { version: 1, plan: example }), { status: 409 })
  assert.throws(() => createMission(db, 1, base), { status: 409 })
  changeMission(db, 2, { id, version: 1, action: 'finish' })
  assert.equal(layout(db, 1).plan.floors[0].rooms[0].name, 'Кухня')
  assert.equal(layout(db).plan.floors[0].rooms[0].name, 'Столовая')
  assert.equal(listMissions(db)[0].inside.version, 1)
  saveLayout(db, { version: 2, plan: example })
  assert.equal(layout(db, 2).plan, null)
  assert.equal(layout(db, 1).version, 1)
})

test('Plan validation rejects overlapping rooms, duplicate floors and invalid furniture before writing', () => {
  for (const alter of [
    (p) => (p.floors[0].rooms[1].x = 0),
    (p) => (p.floors[0].level = p.floors[1].level),
    (p) => (p.floors[0].rooms[0].objects[0].w = 6),
    (p) => (p.floors[0].rooms[0].objects[0].type = 'constructor'),
    (p) => (p.floors[0].rooms[0].objects[0].id = 'sink'),
    (p) => (p.angle = Infinity),
    (p) => (p.floorHeight = -2),
    (p) => (p.floors = []),
  ]) {
    const plan = structuredClone(example)
    alter(plan)
    assert.throws(() => normalizePlan(plan), { status: 400 })
  }
  assert.deepEqual(normalizePlan({ ...example, photo: 'not retained' }), example)
})

test('Missions at one branch are independent and an author rating cannot be liked or altered', (t) => {
  const db = family(t)
  const first = createMission(db, 1, task)
  const second = createMission(db, 1, { ...task, title: 'Третья коробка', warmth: 1 })
  assert.equal(listMissions(db).length, 2)
  assert.throws(() => changeMission(db, 2, { id: first, action: 'heart', version: 1 }))
  for (const warmth of [0, 4, 5, 6, 2.1, '2']) assert.throws(() => createMission(db, 1, { ...task, warmth }))
  changeMission(db, 2, { id: first, version: 1, action: 'finish', warmth: 3 })
  const items = listMissions(db)
  assert.equal(items[0].id, second)
  assert.equal(items[0].warmth, 1)
  assert.equal(items[1].status, 'done')
  assert.equal(items[1].warmth, 3)
  assert.equal(Object.hasOwn(items[1], 'hearts'), false)
})

test('Document data is private, not replayed or sent to Telegram and deleted at completion', async (t) => {
  const db = openDB(':memory:')
  await account(db, 'one', 'Мария', 'test-password')
  await account(db, 'two', 'Саша', 'test-password')
  db.exec('UPDATE users SET telegram=id')
  const server = app(db, { token: 'test:local' })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.close()
    db.close()
  })
  async function req(path, cookie = '', body) {
    return fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, 'x-sidequest': '1', 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
  }
  const login = async (name) =>
    (await req('login', '', { login: name, password: 'test-password' })).headers
      .get('set-cookie')
      .split(';')[0]
  const one = await login('one'),
    two = await login('two')
  const attachment = { name: 'Заказ №1.txt', data: Buffer.from('private-ticket-0987').toString('base64') }
  for (const path of ['document', 'favorites', 'layout', 'missions']) {
    assert.equal((await req(path, '', {})).status, 401)
  }
  for (const path of ['documents/1', 'layouts/1']) assert.equal((await req(path)).status, 401)
  for (const name of ['bad.html', '../path.txt', 'wrong.pdf', 'bad\nname.txt', 'bad.docx']) {
    assert.equal(
      (await req('missions', one, { ...task, documents: [attachment, { ...attachment, name }] })).status,
      400,
    )
  }
  assert.equal((await req('missions', one, { ...task, preview: attachment.data })).status, 400)
  assert.equal(db.prepare('SELECT count(*) n FROM missions').get().n, 0)
  const initial = await (await req('missions', one, { ...task, documents: [attachment] })).json()
  const { id, documents } = initial.missions[0]
  assert.equal(documents[0].name, attachment.name)
  assert.ok(!JSON.stringify(initial).includes(attachment.data))
  const path = 'documents/' + documents[0].id
  for (const cookie of [one, two]) {
    const response = await req(path, cookie)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.match(response.headers.get('content-disposition'), /^attachment;/)
    assert.equal(response.headers.get('content-type'), 'application/octet-stream')
    assert.equal(await response.text(), 'private-ticket-0987')
  }
  const sent = []
  await notify(db, async (...args) => sent.push(args))
  assert.equal(sent.length, 1)
  assert.equal(sent[0].length, 3)
  assert.ok(!JSON.stringify(sent).includes('Заказ №1'))
  assert.ok(!JSON.stringify(sent).includes('private-ticket'))
  const update = { id, version: 1, remove: documents[0].id }
  assert.equal((await req('document', two, update)).status, 200)
  assert.equal((await req('document', one, update)).status, 409)
  assert.equal((await req(path, one)).status, 404)
  assert.equal((await req('document', one, { id, version: 2, add: attachment })).status, 200)
  assert.equal((await req('change', two, { id, version: 3, action: 'finish' })).status, 200)
  assert.equal(db.prepare('SELECT count(*) n FROM documents').get().n, 0)
  const solo = (await (await req('missions', one, { ...task, assignee: 1, documents: [attachment] })).json())
    .missions[0]
  assert.equal((await req('edit', two, { ...solo, assignee: 2, together: true })).status, 403)
  assert.equal((await req('documents/' + solo.documents[0].id, two)).status, 404)
  assert.equal((await (await req('state', two)).json()).missions[0].documents.length, 0)
  assert.equal((await req('change', one, { id: solo.id, version: 1, action: 'cancel' })).status, 200)
  assert.equal(db.prepare('SELECT count(*) n FROM documents').get().n, 0)
})

test('An untimed mission keeps its icon and absence of a due date in the text notification', async (t) => {
  const db = family(t)
  createMission(db, 1, { ...task, warmth: 1 })
  const messages = []
  await notify(db, async (_, text) => messages.push(text))
  assert.equal(messages.length, 1)
  assert.match(messages[0], /\n\+♡  ·  Без срока\n/)
})

test('A reminder without a saved announcement keeps the full map and text fallback', async (t) => {
  const db = family(t)
  const now = Date.UTC(2026, 11, 21, 20, 30)
  const id = createMission(db, 1, { ...task, due: now + 3600000, lead: 30 }, now)
  const pixels = Buffer.from('fixture')
  db.prepare('INSERT INTO previews VALUES (?,?)').run(id, pixels)
  const fake = t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true }))
  const send = messenger('test:local', 'https://missions.example.org')
  await notify(db, send, now)
  await notify(db, send, now + 1800000)
  assert.equal(fake.mock.calls.length, 2)
  for (const [index, call] of fake.mock.calls.entries()) {
    const [url, { body }] = call.arguments
    assert.match(url, /\/sendPhoto$/)
    assert.equal(body.get('chat_id'), '33')
    assert.equal(body.get('photo').type, 'image/jpeg')
    assert.equal(Buffer.compare(Buffer.from(await body.get('photo').arrayBuffer()), pixels), 0)
    assert.match(body.get('caption'), index ? /Скоро срок/ : /Новая миссия/)
    assert.match(body.get('caption'), /\+\+\+♡  ·  До 22 дек.*00:30/)
    assert.equal(
      JSON.parse(body.get('reply_markup')).inline_keyboard[0][0].web_app.url,
      'https://missions.example.org/?mission=' + id,
    )
  }
  fake.mock.mockImplementationOnce(async () => Response.json({ ok: false }, { status: 400 }))
  await send(33, fake.mock.calls[0].arguments[1].body.get('caption'), id, pixels)
  assert.match(fake.mock.calls.at(-1).arguments[1].body.get('text'), /\+\+\+♡  ·  До 22 дек.*00:30/)
  assert.match(fake.mock.calls.at(-1).arguments[0], /\/sendMessage$/)
  changeMission(db, 2, { id, version: 1, action: 'finish' })
  assert.equal(db.prepare('SELECT count(*) n FROM previews').get().n, 0)
})

test('Edits and completion target the original map message, never a later reminder', async (t) => {
  const db = family(t)
  const now = Date.UTC(2026, 11, 21, 20, 30)
  const preview = Buffer.from('ffd8ffc000110802d002d003012200021101031101ffd9', 'hex').toString('base64')
  const original = Buffer.from(preview, 'base64')
  original[3] = 0xc2
  const body = { ...task, due: now + 3600000, lead: 30, preview: original.toString('base64') }
  const id = createMission(db, 1, body, now)
  const send = messenger('test:local', 'https://missions.example.org')
  let number = 60
  const fake = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ ok: true, result: { message_id: ++number } }),
  )
  await notify(db, send, now)
  await notify(db, send, now + 1800000)
  editMission(
    db,
    1,
    { ...body, preview, id, version: 1, title: 'Новая посылка', due: now + 7200000 },
    now + 1800001,
  )
  await notify(db, send, now + 1800002)
  await notify(db, send, now + 1800003)
  assert.deepEqual(
    fake.mock.calls.map((c) => c.arguments[0].split('/').pop()),
    ['sendPhoto', 'sendMessage', 'editMessageMedia'],
  )
  const reminder = fake.mock.calls[1].arguments[1].body
  assert.equal(reminder.get('text'), 'Напоминаю о миссии «Две коробки». Срок через 30 мин.')
  assert.equal(reminder.has('photo'), false)
  assert.deepEqual(JSON.parse(reminder.get('reply_parameters')), {
    message_id: 61,
    allow_sending_without_reply: false,
  })
  assert.equal(reminder.get('reply_markup'), fake.mock.calls[0].arguments[1].body.get('reply_markup'))
  const form = fake.mock.calls[2].arguments[1].body
  assert.equal(form.get('message_id'), '61')
  assert.equal(form.get('chat_id'), '33')
  const media = JSON.parse(form.get('media'))
  assert.equal(media.type, 'photo')
  assert.equal(media.media, 'attach://photo')
  assert.match(media.caption, /Новая миссия · Макс\nНовая посылка\n.*01:30/)
  assert.equal(Buffer.from(await form.get('photo').arrayBuffer()).toString('base64'), preview)
  assert.equal(
    JSON.parse(form.get('reply_markup')).inline_keyboard[0][0].web_app.url,
    'https://missions.example.org/?mission=' + id,
  )
  const title = 'Без нового снимка <2 & 𐐷>'
  editMission(db, 1, { ...task, id, version: 2, title }, now + 1800004)
  await notify(db, send, now + 1800005)
  const [url, { body: caption }] = fake.mock.calls.at(-1).arguments
  assert.match(url, /\/editMessageCaption$/)
  assert.match(caption.get('caption'), /Без нового снимка/)
  assert.equal(caption.get('message_id'), '61')
  changeMission(db, 2, { id, version: 3, action: 'finish' })
  await notify(db, send, now + 1800006)
  await notify(db, send, now + 1800007)
  assert.equal(fake.mock.calls.length, 6)
  const [edit, { body: target }] = fake.mock.calls[4].arguments
  assert.match(edit, /\/editMessageCaption$/)
  assert.equal(target.get('chat_id'), '33')
  assert.equal(target.get('message_id'), '61')
  assert.deepEqual(JSON.parse(target.get('reply_markup')).inline_keyboard, [
    JSON.parse(form.get('reply_markup')).inline_keyboard[0],
  ])
  const [cleanup, { body: keyboard }] = fake.mock.calls[5].arguments
  assert.match(cleanup, /\/editMessageReplyMarkup$/)
  assert.equal(keyboard.get('message_id'), '62')
  assert.equal(keyboard.get('reply_markup'), target.get('reply_markup'))
  assert.equal(target.has('photo'), false)
  assert.equal(target.has('entities'), false)
  assert.equal(target.get('caption'), caption.get('caption').replace('Новая миссия · Макс', '✓ Выполнено'))
  const entities = JSON.parse(target.get('caption_entities'))
  assert.equal(entities.length, 1)
  const [{ type, offset, length }] = entities
  assert.equal(type, 'strikethrough')
  assert.equal(target.get('caption').slice(offset, offset + length), title)
  assert.equal(db.prepare('SELECT count(*) n FROM telegram_messages').get().n, 0)
})

test('A reply restores only the recipient’s original card and applies the latest title', async (t) => {
  const db = family(t)
  const publicUrl = 'https://missions.example.org'
  const send = messenger('test:local', publicUrl)
  const receive = telegramUpdates(db, send, publicUrl)
  const id = createMission(db, 1, task)
  await notify(db, async () => {}) // The previous release did not persist the sent ID.
  editMission(db, 1, { ...task, id, version: 1, title: 'Три коробки' })
  const fake = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ ok: true, result: { message_id: 90 } }),
  )
  const card = {
    from: { is_bot: true },
    message_id: 51,
    photo: [{}],
    caption: 'Новая миссия · Макс\nДве коробки',
    reply_markup: { inline_keyboard: [[{ web_app: { url: publicUrl + '/?mission=' + id } }]] },
  }
  let update = 0
  const sync = (recipient, original) => {
    const chat = { type: 'private', id: recipient }
    return receive({
      update_id: ++update,
      message: { chat, from: { id: recipient }, text: '/sync', reply_to_message: { chat, ...original } },
    })
  }
  await sync(22, card)
  await sync(33, { ...card, caption: 'Скоро срок миссии' })
  await sync(33, { ...card, forward_origin: {} })
  await sync(33, { ...card, reply_markup: {} })
  assert.equal(db.prepare('SELECT count(*) n FROM telegram_messages').get().n, 0)
  fake.mock.resetCalls()
  await sync(33, card)
  await notify(db, send)
  await notify(db, send)
  assert.equal(fake.mock.calls.length, 1)
  const [method, { body }] = fake.mock.calls[0].arguments
  assert.match(method, /\/editMessageCaption$/)
  assert.equal(body.get('chat_id'), '33')
  assert.equal(body.get('message_id'), '51')
  assert.match(body.get('caption'), /\nТри коробки\n/)
  await sync(33, { ...card, message_id: 52 })
  assert.equal(db.prepare('SELECT message_id FROM telegram_messages').get().message_id, 51)
  editMission(db, 1, { ...task, id, version: 2, title: 'Четыре коробки' })
  await notify(db, send)
  assert.match(fake.mock.calls.at(-1).arguments[1].body.get('caption'), /\nЧетыре коробки\n/)
})

test('Only the invited participant gets a reply with the updated meeting title and remaining time', async (t) => {
  const db = family(t)
  const now = Date.now()
  const plan = { ...task, together: true, title: 'Парк', due: now + 180 * 60000, lead: 120 }
  const id = createMission(db, 1, plan, now)
  const send = messenger('test:local', 'https://missions.example.org')
  const fake = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ ok: true, result: { message_id: 46 } }),
  )
  await notify(db, send, now)
  editMission(db, 2, { ...plan, id, version: 1, title: 'Набережная' }, now + 60000)
  await notify(db, send, now + 60000)
  await notify(db, send, now + 65 * 60000)
  assert.equal(fake.mock.calls.length, 4)
  const forms = fake.mock.calls.slice(2).map((c) => c.arguments[1].body)
  const invitee = forms.find((form) => form.get('chat_id') === '33')
  const author = forms.find((form) => form.get('chat_id') === '22')
  assert.equal(JSON.parse(invitee.get('reply_parameters')).message_id, 46)
  assert.equal(invitee.get('text'), 'Напоминаю о встрече «Набережная». Начало через 1 ч 55 мин.')
  assert.equal(author.has('reply_parameters'), false)
  assert.match(author.get('text'), /^Скоро встреча\nНабережная\n/)
})

test('Only a missing reply target falls back to the full reminder, once', async (t) => {
  const db = family(t)
  const minute = 60000
  const now = Date.now()
  const id = createMission(db, 1, { ...task, due: now + 120 * minute, lead: 60 }, now)
  db.prepare('INSERT INTO previews VALUES (?,?)').run(id, Buffer.from('snapshot'))
  const send = messenger('test:local', 'https://missions.example.org')
  const fake = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ ok: true, result: { message_id: 65 } }),
  )
  t.mock.method(console, 'warn', () => {})
  await notify(db, send, now)
  fake.mock.mockImplementationOnce(async () => Response.json({ ok: false }, { status: 503 }))
  await notify(db, send, now + 60 * minute)
  assert.equal(fake.mock.calls.length, 2)
  assert.equal(
    fake.mock.calls[1].arguments[1].body.get('text'),
    'Напоминаю о миссии «Две коробки». Срок через 1 ч.',
  )
  fake.mock.mockImplementationOnce(async () =>
    Response.json(
      { ok: false, description: 'Bad Request: message to be replied not found' },
      { status: 400 },
    ),
  )
  await notify(db, send, now + 62 * minute)
  await notify(db, send, now + 63 * minute)
  assert.deepEqual(
    fake.mock.calls.map((c) => c.arguments[0].split('/').pop()),
    ['sendPhoto', 'sendMessage', 'sendMessage', 'sendPhoto'],
  )
  assert.match(fake.mock.calls[2].arguments[1].body.get('text'), /через 58 мин/)
  const fallback = fake.mock.calls[3].arguments[1].body
  assert.match(fallback.get('caption'), /Скоро срок миссии\nДве коробки/)
  assert.equal(fallback.has('reply_parameters'), false)
  assert.equal(db.prepare('SELECT count(*) n FROM telegram_messages').get().n, 0)
})

test('Edits during send and retry converge on the latest text without creating a duplicate', async (t) => {
  const db = family(t)
  const id = createMission(db, 1, task)
  const send = messenger('test:local', 'https://missions.example.org')
  const edit = (version, title) => editMission(db, 1, { ...task, id, version, title })
  t.mock.method(console, 'warn', () => {})
  const fake = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ ok: true, result: { message_id: 50 } }),
  )
  fake.mock.mockImplementationOnce(async () => {
    edit(1, 'Первая правка')
    return Response.json({ ok: true, result: { message_id: 50 } })
  })
  fake.mock.mockImplementationOnce(async () => Response.json({ ok: false }, { status: 503 }), 1)
  await notify(db, send)
  edit(2, 'Вторая правка')
  fake.mock.mockImplementationOnce(async () => {
    edit(3, 'Последняя правка')
    return Response.json({ ok: true, result: { message_id: 50 } })
  })
  await notify(db, send)
  fake.mock.mockImplementationOnce(async () =>
    Response.json({ ok: false, description: 'Bad Request: message is not modified' }, { status: 400 }),
  )
  await notify(db, send)
  await notify(db, send)
  const calls = fake.mock.calls.map((c) => c.arguments)
  assert.equal(calls.length, 4)
  assert.match(calls[0][0], /\/sendMessage$/)
  for (const [index, [url, { body }]] of calls.slice(1).entries()) {
    assert.match(url, /\/editMessageText$/)
    assert.equal(body.get('chat_id'), '33')
    assert.equal(body.get('message_id'), '50')
    assert.equal(
      body.get('text').split('\n')[1],
      ['Первая правка', 'Вторая правка', 'Последняя правка'][index],
    )
  }
})

test('A pending correction cannot follow a reassignment or a changed Telegram account', async (t) => {
  const db = family(t)
  const send = messenger('test:local', 'https://missions.example.org')
  const fake = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ ok: true, result: { message_id: 77 } }),
  )
  const id = createMission(db, 1, task)
  await notify(db, send)
  editMission(db, 1, { ...task, id, version: 1, title: 'Исправить' })
  editMission(db, 1, { ...task, id, version: 2, assignee: 1 })
  await notify(db, send)
  assert.equal(fake.mock.calls.length, 1)
  editMission(db, 1, { ...task, id, version: 3 })
  await notify(db, send)
  assert.equal(fake.mock.calls.length, 2)
  assert.match(fake.mock.calls[1].arguments[0], /\/sendMessage$/)
  editMission(db, 1, { ...task, id, version: 4, title: 'Новая правка' })
  db.exec('UPDATE users SET telegram=44 WHERE id=2')
  await notify(db, send)
  assert.equal(fake.mock.calls.length, 2)
  assert.equal(db.prepare('SELECT count(*) n FROM telegram_messages').get().n, 0)
})

test('Completion during delivery edits the late announcement once, cancellation leaves it alone', async (t) => {
  const db = family(t)
  const send = messenger('test:local', 'https://missions.example.org')
  const id = createMission(db, 1, task)
  const fake = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ ok: true, result: { message_id: 92 } }),
  )
  fake.mock.mockImplementationOnce(async () => {
    changeMission(db, 2, { id, version: 1, action: 'finish' })
    return Response.json({ ok: true, result: { message_id: 91 } })
  })
  fake.mock.mockImplementationOnce(
    async () =>
      Response.json({ ok: false, description: "Bad Request: message can't be edited" }, { status: 400 }),
    1,
  )
  await notify(db, send)
  await notify(db, send)
  const cancelled = createMission(db, 1, task)
  await notify(db, send)
  changeMission(db, 1, { id: cancelled, version: 1, action: 'cancel' })
  await notify(db, send)
  assert.deepEqual(
    fake.mock.calls.map((c) => c.arguments[0].split('/').pop()),
    ['sendMessage', 'editMessageText', 'sendMessage'],
  )
  assert.equal(fake.mock.calls[1].arguments[1].body.get('message_id'), '91')
  assert.equal(db.prepare('SELECT count(*) n FROM telegram_messages').get().n, 0)
})
