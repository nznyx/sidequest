import test from 'node:test'
import assert from 'node:assert/strict'
import { openDB } from '../server/db.js'
import { createMission, editMission, changeMission, listMissions } from '../server/missions.js'
import { chatParser, chatReply } from '../server/chat.js'
import { searchMissions } from '../server/mission-search.js'
import { telegramUpdates, notify } from '../server/telegram.js'

const task = { title: 'Забрать заказ из Ozon', type: 'parcel', assignee: 1 }
const lookup = (query, intent = 'edit') => ({ tool: 'search_missions', query, intent })
const finish = { tool: 'finish_mission', ref: 1 }
const edit = (changes) => ({ tool: 'edit_mission', ref: 1, changes })
const event = (update_id, text, reply_to_message) => ({
  update_id,
  message: { chat: { id: 72, type: 'private' }, from: { id: 72 }, text, reply_to_message },
})
const setup = (t) => {
  const db = openDB(':memory:')
  db.exec("INSERT INTO users(login,name,password,telegram) VALUES ('a','Саша','',72), ('b','Катя','',74)")
  t.after(() => db.close())
  return db
}

test('BM25F weighs fields before saturation, counts document frequency once and returns ten active hits', (t) => {
  const db = setup(t)
  const add = (values) => createMission(db, 1, { ...task, ...values })
  const done = add({ title: 'Чай' })
  changeMission(db, 1, { id: done, version: 1, action: 'finish' })
  const cancelled = add({ title: 'Чай' })
  changeMission(db, 1, { id: cancelled, version: 1, action: 'cancel' })
  const a = add({ title: 'Чай', note: 'чай' })
  const b = add({ title: 'Чай' })
  const c = add({ items: [{ name: 'Чай' }] })
  const d = add({ note: 'Чай' })
  const long = Array.from({ length: 11 }, () => add({ note: 'чай ' + 'слово '.repeat(60) }))
  const ids = (q) => searchMissions(db, q).map((r) => r.id)
  assert.deepEqual(ids('чай ЧАЙ'), [a, b, c, d, ...long.slice(-6).reverse()])
  assert.deepEqual(ids('!!!'), [])
  assert.deepEqual(ids('несуществующее'), [])
  const rare = add({
    title: 'Зайти в аптеку',
    type: 'pharmacy',
    note: 'ёлочка',
    place: { name: 'Маяк', lat: 32, lng: 48, address: 'Светлая 15' },
  })
  for (const query of ['аптека', 'елочка', 'маяк', 'Светлая']) assert.deepEqual(ids(query), [rare])
  assert.equal(ids('из Озона').length, 10)
  assert.deepEqual(ids('из аптеки'), [rare])
  assert.equal(ids('чай аптека')[0], rare)
})

test('Model requests the search. Only ten projected hits reach the next call, never files, coordinates, stored IDs or past tasks', async (t) => {
  const db = setup(t)
  for (let i = 0; i < 11; i++)
    createMission(db, 2, {
      ...task,
      title: 'Заказ ' + i,
      note: 'Заметка ' + i,
      items: [{ name: 'Батон' }],
      place: { name: 'ПВЗ', address: 'Скрытый адрес', lat: 55.123789, lng: 22 },
      documents: [{ name: 'личное.txt', data: 'dGVzdA==' }],
    })
  const id = createMission(db, 1, { ...task, title: 'Заказ архив' })
  changeMission(db, 1, { id, version: 1, action: 'finish' })
  let step = 0
  const mock = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      choices: [{ message: { content: JSON.stringify(step++ ? finish : lookup('заказ', 'finish')) } }],
    }),
  )
  const parse = chatParser({ AI_MODEL: 'test', AI_BASE_URL: 'https://example.org', AI_API_KEY: 'fake' })
  const reply = await chatReply(db, parse, 72, 1, 'Я забрал заказ')
  assert.equal(mock.mock.callCount(), 2)
  const payloads = mock.mock.calls.map((c) => c.arguments[1].body)
  assert.doesNotMatch(payloads[0], /Заметка 10|Батон/)
  const { lookup: result } = JSON.parse(JSON.parse(payloads[1]).messages.at(-1).content)
  assert.equal(result.matches.length, 10)
  assert.equal(result.matches[0].note, 'Заметка 10')
  assert.equal(result.matches[0].items[0].name, 'Батон')
  assert.doesNotMatch(
    JSON.stringify(result),
    /55\.123789|личное|Скрытый|архив|Заметка 0|"id"|"version"|telegram/,
  )
  assert.match(reply.text, /10\. Заказ 1 /)
  assert.doesNotMatch(reply.text, /Заметка|Батон/)
  assert.equal(listMissions(db).filter((m) => !m.finished).length, 11)
})

test('An ambiguous completion waits for a valid choice across restarts. A retry never completes another hit', async (t) => {
  const db = setup(t)
  const first = createMission(db, 2, task)
  const second = createMission(db, 2, { ...task, title: 'Забрать заказ из СДЭК' })
  const send = t.mock.fn(async () => {})
  const parse = t.mock.fn(async (turns, now, { lookup: result }) =>
    result ? finish : lookup('заказ', 'finish'),
  )
  const receive = () => telegramUpdates(db, send, null, parse)
  await receive()(event(1, 'Заказ забрал'))
  assert.match(send.mock.calls[0].arguments[1], /Ответьте номером/)
  await receive()(event(2, '3'))
  assert.equal(
    listMissions(db).some((m) => m.finished),
    false,
  )
  const retry = event(3, '2')
  await receive()(retry)
  await receive()(retry)
  assert.equal(parse.mock.callCount(), 3)
  assert.equal(listMissions(db).find((m) => m.id === first).status, 'done')
  assert.equal(listMissions(db).find((m) => m.id === second).status, 'taken')
  assert.equal(db.prepare('SELECT count(*) n FROM telegram_dialogs').get().n, 0)
})

test('A partial edit keeps existing checkmarks, files, place, reminder interval and original author; Telegram sync uses the original message', async (t) => {
  const db = setup(t)
  const place = { name: 'Маяк', lat: 50, lng: 30 }
  const id = createMission(db, 2, {
    ...task,
    place,
    lead: 60,
    due: Date.parse('2098-01-01T10:00:00Z'),
    note: 'код',
    warmth: 3,
    items: [{ name: 'Хлеб' }, { name: 'Чай' }, { name: 'Чай' }],
    documents: [{ name: 'чек.txt', data: 'dGVzdA==' }],
  })
  changeMission(db, 1, { id, action: 'toggle', index: 2, version: 1 })
  await notify(db, async () => ({ message_id: 501 }))
  const due = '2098-01-02T19:00:00+03:00'
  const parse = async (turns, now, context) =>
    context.lookup ? edit({ due, addItems: ['Молоко'], removeItems: [2] }) : lookup('озон')
  const r = await chatReply(db, parse, 72, 1, 'Перенеси заказ и добавь молоко вместо второго пункта')
  assert.equal(r.mission, id)
  const [m] = listMissions(db)
  assert.equal(m.author, 2)
  assert.equal(m.assignee, 1)
  assert.equal(m.note, 'код')
  assert.equal(m.warmth, 3)
  assert.equal(m.documents.length, 1)
  assert.deepEqual(m.place, place)
  assert.equal(m.reminder, Date.parse(due) - 3600000)
  assert.deepEqual(
    m.items.map((i) => [i.name, !!i.done]),
    [
      ['Хлеб', false],
      ['Чай', true],
      ['Молоко', false],
    ],
  )
  assert.equal(
    db.prepare('SELECT pending FROM telegram_messages WHERE message_id=501').get().pending,
    m.version,
  )
})

test('A direct reply is bound to the saved card; required items and assignee permissions still apply', async (t) => {
  const db = setup(t)
  const id = createMission(db, 2, { ...task, items: [{ name: 'Хлеб' }] })
  await notify(db, async () => ({ message_id: 505 }))
  const parse = t.mock.fn(async () => finish)
  const send = t.mock.fn(async () => {})
  const receive = telegramUpdates(db, send, null, parse)
  const reply = { from: { is_bot: true }, chat: { id: 72 }, message_id: 505 }
  await receive(event(1, 'Готово', reply))
  assert.match(send.mock.calls[0].arguments[1], /обязательные/)
  changeMission(db, 1, { id, version: 1, action: 'toggle', index: 0 })
  const denied = await chatReply(
    db,
    async (t, n, c) => (c.lookup ? finish : lookup('Ozon', 'finish')),
    74,
    2,
    'Заказ выполнен',
  )
  assert.match(denied.text, /недоступно/)
  assert.equal(listMissions(db)[0].status, 'taken')
  await receive(event(3, 'Готово', reply))
  assert.equal(listMissions(db)[0].status, 'done')
  assert.equal(parse.mock.calls[1].arguments[2].lookup.direct, true)
})

test('Stale versions, missed searches, fabricated references and attempts to switch tools cannot mutate missions', async (t) => {
  const db = setup(t)
  const id = createMission(db, 1, task)
  let n = 0
  for (const [request, output] of [
    [lookup('чай'), edit({ title: 'Другое' })],
    [lookup('заказ'), finish],
    [lookup('заказ'), { ...edit({ title: 'Другое' }), ref: 2 }],
    [lookup('заказ'), { missions: [{ title: 'Дубль', who: 'self' }] }],
    [lookup('заказ'), edit({ assignee: 2 })],
    [lookup('заказ', 'show'), finish],
  ]) {
    const parse = async (t, n, c) => (c.lookup ? output : request)
    await chatReply(db, parse, 72, ++n, 'Перенести')
    await chatReply(db, parse, 72, ++n, '/cancel')
    assert.deepEqual(
      listMissions(db).map((m) => m.version),
      [1],
    )
  }
  const parse = async (t, n, c) => {
    if (!c.lookup) return lookup('заказ')
    editMission(db, 1, { ...task, id, version: 1, title: 'Новая версия' })
    return edit({ title: 'Старая версия' })
  }
  assert.match((await chatReply(db, parse, 72, ++n, 'Измени заказ')).text, /изменилась/)
  assert.equal(listMissions(db)[0].title, 'Новая версия')
})

test('An address clarification edits the matched mission without leaking local option coordinates', async (t) => {
  const db = setup(t)
  const id = createMission(db, 2, task)
  const parse = t.mock.fn(async (turns, now, c) =>
    c.lookup ? edit({ search: { street: 'Лесной', house: '33' }, who: 'together' }) : lookup('заказ'),
  )
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      features: [1, 2].map((n) => ({
        geometry: { type: 'Point', coordinates: [30 + n / 10, 59.93] },
        properties: { street: 'Лесной', housenumber: '33 к' + n, city: 'Город' },
      })),
    }),
  )
  const result = await chatReply(db, parse, 72, 1, 'Перенеси заказ на Лесной 33, пойдём вместе')
  assert.match(result.text, /Выберите номер/)
  assert.equal(listMissions(db)[0].version, 1)
  await chatReply(db, parse, 72, 2, '2')
  assert.equal(parse.mock.callCount(), 2)
  const [m] = listMissions(db)
  assert.equal(m.id, id)
  assert.equal(m.version, 2)
  assert.equal(m.place.lng, 30.2)
  assert.equal(m.together, true)
  assert.equal(m.assignee, 1)
})

test('Empty results allow a second query. A failed receipt and retry cannot append groceries twice', async (t) => {
  const db = setup(t)
  createMission(db, 1, { ...task, title: 'Продукты', type: 'shopping' })
  const parse = t.mock.fn(async (t, n, c) =>
    !c.lookup
      ? lookup('булочная')
      : c.lookup.matches.length
        ? edit({ addItems: ['Молоко'] })
        : lookup('покупки'),
  )
  const send = t.mock.fn(async () => {})
  send.mock.mockImplementationOnce(async () => {
    throw Error('offline')
  })
  const request = event(9, 'Добавь молоко')
  await assert.rejects(telegramUpdates(db, send, null, parse)(request), /offline/)
  await telegramUpdates(db, send, null, parse)(request)
  assert.equal(parse.mock.callCount(), 3)
  assert.equal(listMissions(db)[0].version, 2)
  assert.deepEqual(
    listMissions(db)[0].items.map((i) => i.name),
    ['Молоко'],
  )
})

test('Changing the linked account during search stops the second provider request', async (t) => {
  const db = setup(t)
  createMission(db, 1, task)
  const parse = t.mock.fn(async () => {
    db.exec('UPDATE users SET telegram=NULL WHERE id=1')
    return lookup('заказ', 'finish')
  })
  const r = await chatReply(db, parse, 72, 1, 'Готово')
  assert.match(r.text, /Привязка/)
  assert.equal(parse.mock.callCount(), 1)
  assert.equal(listMissions(db)[0].status, 'taken')
})
