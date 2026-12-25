import test from 'node:test'
import assert from 'node:assert/strict'
import { openDB } from '../server/db.js'
import { chatParser } from '../server/chat.js'
import { listMissions, changeMission } from '../server/missions.js'
import { telegramUpdates, messenger, notify } from '../server/telegram.js'

const base = 'https://missions.example.org'
const config = {
  AI_BASE_URL: 'https://model.example.org/v1/',
  AI_MODEL: 'fast',
  AI_API_KEY: 'secret-key',
  TZ: 'Europe/Moscow',
}
const parcel = { title: 'Забрать заказ из Ozon', type: 'parcel', who: 'partner', place: 'Ozon' }
const event = (id, text, chat = 77123) => ({
  update_id: id,
  message: { text, chat: { id: chat, type: 'private' }, from: { id: chat } },
})
function family(t) {
  const db = openDB(':memory:')
  db.exec(
    "INSERT INTO users(login,name,password,telegram) VALUES ('a','Саша','',77123),('b','Алёна','',88234)",
  )
  t.after(() => db.close())
  return db
}

test('Plain text creates a mission with a local place and a button. Notification and completion use the normal flow', async (t) => {
  const db = family(t)
  const send = messenger('test:local', base)
  const receive = telegramUpdates(db, send, base, chatParser(config))
  const fake = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ ok: true, result: { message_id: 92 } }),
  )
  fake.mock.mockImplementationOnce(async () =>
    Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              missions: [{ ...parcel, assignee: 1, photo: 'not-an-attachment', lat: 15 }],
            }),
          },
        },
      ],
    }),
  )
  const request = event(1, 'Забери заказ с озона')
  await Promise.all([receive(request), receive(request)])
  await receive(request)
  const [m] = listMissions(db)
  assert.equal(listMissions(db).length, 1)
  assert.equal(m.author, 1)
  assert.equal(m.assignee, 2)
  assert.equal(m.warmth, 2)
  assert.equal(m.due, null)
  assert.equal(m.place.lat, 59.92704)
  assert.equal(m.photo, 0)
  assert.equal(fake.mock.calls.length, 2)
  const [url, options] = fake.mock.calls[0].arguments
  assert.equal(url, config.AI_BASE_URL + 'chat/completions')
  assert.equal(options.headers.authorization, 'Bearer secret-key')
  assert.equal(options.redirect, 'error')
  assert.ok(options.signal)
  const input = JSON.parse(options.body)
  assert.equal(input.model, config.AI_MODEL)
  assert.deepEqual(input.messages.slice(1), [{ role: 'user', content: request.message.text }])
  assert.doesNotMatch(options.body, /77123|59\.92704|secret-key|test:local/)
  const receipt = fake.mock.calls[1].arguments[1].body
  assert.equal(receipt.get('chat_id'), '77123')
  assert.match(receipt.get('text'), /Алёна/)
  assert.equal(
    JSON.parse(receipt.get('reply_markup')).inline_keyboard[0][0].web_app.url,
    base + '/?mission=' + m.id,
  )
  await notify(db, send)
  assert.equal(fake.mock.calls[2].arguments[1].body.get('chat_id'), '88234')
  changeMission(db, 2, { id: m.id, version: 1, action: 'finish' })
  await notify(db, send)
  assert.match(fake.mock.calls[3].arguments[0], /editMessageText$/)
})

test('Follow-ups are ordered and isolated, create three missions atomically and reset the conversation', async (t) => {
  const db = family(t)
  const send = t.mock.fn(async () => {})
  const due = '2098-01-02T18:30:00+03:00'
  const turns = []
  const parse = async (messages) => {
    turns.push(structuredClone(messages))
    if (messages[0].content === 'Покупки' && messages.length === 1) return { question: 'Кто купит?' }
    if (messages.length === 1) return { missions: [] }
    return {
      missions: [
        { who: 'Алена', title: 'Продукты', type: 'shopping', items: ['Чай', 'Рис'], warmth: 3, due },
        { who: 'self', title: 'Проверить почту' },
        { who: 'together', title: 'В кино', type: 'date' },
      ],
    }
  }
  const receive = telegramUpdates(db, send, base, parse)
  await Promise.all([receive(event(1, 'Покупки')), receive(event(2, 'Алёна, и ещё два дела'))])
  assert.equal(send.mock.calls[0].arguments[1], 'Кто купит?')
  assert.deepEqual(
    turns[1].map((m) => m.role),
    ['user', 'assistant', 'user'],
  )
  const tasks = listMissions(db)
  assert.equal(tasks.length, 3)
  const shopping = tasks.find((m) => m.type === 'shopping')
  assert.equal(shopping.assignee, 2)
  assert.equal(shopping.warmth, 3)
  assert.deepEqual(
    shopping.items.map((i) => i.name),
    ['Чай', 'Рис'],
  )
  assert.equal(shopping.reminder, Date.parse(due) - 3600000)
  assert.equal(tasks.find((m) => m.type === 'other').assignee, 1)
  assert.equal(tasks.find((m) => m.type === 'date').together, true)
  await receive(event(3, 'Покупки', 88234))
  await receive(event(4, 'Привет'))
  assert.equal(turns[3].length, 1)
  await receive(event(5, '/cancel', 88234))
  assert.equal(turns.length, 4)
  assert.equal(db.prepare('SELECT count(*) n FROM telegram_dialogs').get().n, 0)
  assert.equal(listMissions(db).length, 3)
})

test('A provider outage after a question keeps the context. A lost Telegram acknowledgement cannot duplicate the batch', async (t) => {
  const db = family(t)
  const send = t.mock.fn(async () => {})
  const parse = t.mock.fn(async () => ({ missions: [parcel, { who: 'self', title: 'Проверить чек' }] }))
  parse.mock.mockImplementationOnce(async () => ({ missions: [{ title: 'Проверить чек' }] }))
  const receive = telegramUpdates(db, send, base, parse)
  await receive(event(1, 'Проверить чек'))
  assert.match(send.mock.calls[0].arguments[1], /Кто/)
  parse.mock.mockImplementationOnce(async () => {
    throw Error('secret-key')
  })
  await receive(event(2, 'Я'))
  assert.match(send.mock.calls[1].arguments[1], /^Провайдер не отвечает/)
  assert.equal(listMissions(db).length, 0)
  send.mock.mockImplementationOnce(async () => {
    throw Error('network')
  })
  await assert.rejects(receive(event(3, 'Я и ещё заказ')), /network/)
  assert.equal(parse.mock.calls[2].arguments[0].length, 3)
  const again = telegramUpdates(db, send, base, parse)
  await again(event(3, 'Я и ещё заказ'))
  await again(event(3, 'Я и ещё заказ'))
  assert.equal(parse.mock.calls.length, 3)
  assert.equal(listMissions(db).length, 2)
  assert.equal(send.mock.calls[2].arguments[1], send.mock.calls[3].arguments[1])
  assert.equal(db.prepare('SELECT count(*) n FROM telegram_replies').get().n, 0)
})

test('Invalid batches roll back. Excess missions prompt a choice, expiry and cancellation clear state', async (t) => {
  const db = family(t)
  const send = t.mock.fn(async () => {})
  const parse = t.mock.fn(async () => ({ missions: [parcel, { ...parcel, warmth: 9 }] }))
  const receive = telegramUpdates(db, send, base, parse)
  await receive(event(1, 'две'))
  assert.match(send.mock.calls[0].arguments[1], /Не удалось/)
  assert.equal(listMissions(db).length, 0)
  parse.mock.mockImplementationOnce(async () => ({ missions: Array(4).fill(parcel) }))
  await receive(event(2, 'четыре'))
  assert.match(send.mock.calls[1].arguments[1], /Какие оставить/)
  await notify(db, send, Date.now() + 16 * 60000)
  await receive(event(3, 'другое'))
  assert.equal(parse.mock.calls[2].arguments[0].length, 1)
  assert.equal(listMissions(db).length, 0)
})

test('Only linked private chats can use the configured provider and unlinking during a request prevents creation', async (t) => {
  const db = family(t)
  const send = t.mock.fn(async () => {})
  const parse = t.mock.fn(async () => {
    db.exec('UPDATE users SET telegram=NULL WHERE id=1')
    return { missions: [parcel] }
  })
  const receive = telegramUpdates(db, send, base, parse)
  await receive(event(1, 'Чужой чат', 111))
  await receive(event(2, '/unknown'))
  const group = event(3, 'Группа')
  group.message.chat.type = 'group'
  await receive(group)
  await receive({ update_id: 4, message: { ...event(4, 'Переслано').message, forward_origin: {} } })
  await telegramUpdates(db, send, base)(event(5, 'Нет настроек'))
  assert.equal(parse.mock.calls.length, 0)
  assert.equal(send.mock.calls.length, 2)
  await receive(event(6, 'Заказ'))
  assert.equal(parse.mock.calls.length, 1)
  assert.equal(listMissions(db).length, 0)
})

test('HTTP errors and malformed model responses stay out of chat and never create tasks', async (t) => {
  const db = family(t)
  const send = t.mock.fn(async () => {})
  const receive = telegramUpdates(db, send, base, chatParser(config))
  const fake = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ choices: [{ message: { content: 'bad' } }] }),
  )
  fake.mock.mockImplementationOnce(async () => new Response('private debug', { status: 503 }))
  await receive(event(1, 'Создай задачу'))
  await receive(event(2, 'Повтор'))
  assert.equal(send.mock.calls.length, 2)
  for (const { arguments: args } of send.mock.calls)
    assert.match(args[1], /^Провайдер не отвечает\. Миссий не создано\. Повторите сообщение позже\.$/)
  assert.equal(listMissions(db).length, 0)
  assert.equal(chatParser({ ...config, AI_BASE_URL: 'http://example.org/v1' }), undefined)
})

test('OpenRouter uses one ordered free model list and reports 429 without creating a mission', async (t) => {
  const db = family(t)
  const timeout = t.mock.method(AbortSignal, 'timeout')
  const models = [
    'google/gemma-4-26b-a4b-it:free',
    'nvidia/nemotron-3.5-super-vl:free',
    'prime-intellect/intellect-4:free',
  ]
  const parse = chatParser({
    ...config,
    AI_BASE_URL: 'https://openrouter.ai/api/v1',
    AI_MODEL: models.join(','),
  })
  const send = t.mock.fn(async () => {})
  const receive = telegramUpdates(db, send, base, parse)
  const fake = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: { code: 429, message: 'provider information' } }, { status: 429 }),
  )
  await receive(event(1, 'Забери заказ'))
  const body = JSON.parse(fake.mock.calls[0].arguments[1].body)
  assert.deepEqual(body.models, models)
  assert.equal(body.reasoning, undefined)
  assert.equal(body.model, undefined)
  assert.equal(timeout.mock.calls[0].arguments[0], 300000)
  assert.equal(fake.mock.calls.length, 1)
  assert.match(send.mock.calls[0].arguments[1], /лимит запросов/)
  assert.equal(listMissions(db).length, 0)
  fake.mock.mockImplementationOnce(async () =>
    Response.json({
      model: models[1],
      choices: [{ message: { content: JSON.stringify({ missions: [parcel] }) } }],
    }),
  )
  await receive(event(2, 'Забери заказ'))
  assert.equal(listMissions(db).length, 1)
  assert.equal(send.mock.calls[1].arguments[2], 1)
  assert.equal(
    chatParser({
      ...config,
      AI_BASE_URL: 'https://openrouter.ai/api/v1',
      AI_MODEL: models.join(',') + ',paid',
    }),
    undefined,
  )
  assert.equal(
    chatParser({ ...config, AI_BASE_URL: 'https://openrouter.ai/api/v1', AI_MODEL: models[0] + ',paid' }),
    undefined,
  )
})

function savedPlaces(db) {
  const put = db.prepare('INSERT INTO places VALUES(?,?)')
  for (const [slot, name] of [
    ['home', 'Дом'],
    ['work1', 'Маяк'],
    ['work2', 'Орбита'],
  ])
    put.run(slot, JSON.stringify({ name, lat: 51.12345, lng: 42, address: 'Тайный адрес' }))
  const kitchen = {
    id: 'real-room',
    name: 'Кухня',
    objects: [
      { id: 'espresso', name: 'Кофемашина', type: 'coffeeMachine' },
      { id: 'desk', name: 'Секретный стол', type: 'table' },
    ],
  }
  db.prepare('INSERT INTO layouts VALUES(7,?)').run(
    JSON.stringify({ floors: [{ level: 4, rooms: [kitchen] }] }),
  )
  const add = db.prepare('INSERT INTO favorites VALUES(?,1,?)')
  for (const [owner, names] of [
    [0, ['Сквер']],
    [1, ['Бег', 'Север']],
    [2, ['Юг']],
  ])
    add.run(
      owner,
      JSON.stringify({
        names: [],
        points: names.map((name) => ({
          name,
          preset: 'walk',
          lat: 55.87654,
          lng: owner,
          address: 'Тайный адрес',
        })),
      }),
    )
}

test('Chat distinguishes the sender from the beneficiary and binds drinks to the current kitchen', async (t) => {
  const db = family(t)
  savedPlaces(db)
  const send = t.mock.fn(async () => {})
  const receive = telegramUpdates(db, send, base, chatParser(config))
  const fake = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              missions: [
                {
                  title: 'Сделать Саше протеиновый коктейль',
                  type: 'coffee',
                  who: 'partner',
                  place: 'Кухня',
                  due: '2098-01-02T21:30:00+03:00',
                  inside: { room: 'forged' },
                },
              ],
            }),
          },
        },
      ],
    }),
  )
  await receive(event(1, 'Сделать Саше протеиновый коктейль к 21:30 сегодня'))
  const prompt = JSON.parse(fake.mock.calls[0].arguments[1].body).messages[0].content
  assert.match(prompt, /"self":"Саша"/)
  assert.match(prompt, /"partner":"Алёна"/)
  for (const label of ['Маяк', 'Орбита', 'Кухня', 'Кофемашина', 'Сквер', 'коктейл'])
    assert.ok(prompt.includes(label), label)
  assert.doesNotMatch(
    prompt,
    /Секретный стол|реальный адрес|Тайный адрес|51\.12345|55\.87654|real-room|espresso|77123|88234|Север|Юг/,
  )
  const [m] = listMissions(db)
  assert.equal(m.assignee, 2)
  assert.equal(m.type, 'coffee')
  assert.equal(m.lead, 15)
  assert.equal(m.place, null)
  assert.deepEqual(m.inside, { version: 7, level: 4, room: 'real-room', object: null, label: 'Кухня' })
  assert.match(send.mock.calls[0].arguments[1], /Кухня/)
})

function addPrinters(db, version, ...names) {
  const room = {
    id: 'studio',
    name: 'Мастерская',
    objects: names.map((name, i) => ({ id: 'machine-' + i, name, type: 'printer3d' })),
  }
  db.prepare('INSERT INTO layouts VALUES(?,?)').run(
    version,
    JSON.stringify({ floors: [{ level: 2, rooms: [room] }] }),
  )
}

test('A generic home reply after a follow-up binds printed ornaments to the only 3D printer', async (t) => {
  const db = family(t)
  savedPlaces(db)
  addPrinters(db, 8, 'Мой станок')
  const send = t.mock.fn(async () => {})
  const receive = telegramUpdates(db, send, base, chatParser(config))
  const due = '2098-01-02T21:00:00+03:00'
  const answers = [
    { question: 'Кто печатает?' },
    { missions: [{ title: 'Распечатать звёздочки для ёлки', who: 'self', place: 'home', due }] },
  ]
  const fake = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ choices: [{ message: { content: JSON.stringify(answers.shift()) } }] }),
  )
  await receive(event(1, 'распечатать звездочки для елки завтра до 21'))
  assert.equal(listMissions(db).length, 0)
  await receive(event(2, 'Саша'))
  const [m] = listMissions(db)
  assert.deepEqual(m.inside, {
    version: 8,
    level: 2,
    room: 'studio',
    object: 'machine-0',
    label: 'Мастерская · Мой станок',
  })
  assert.equal(m.place, null)
  assert.equal(m.assignee, 1)
  assert.equal(m.due, Date.parse(due))
  assert.match(send.mock.calls[1].arguments[1], /Мастерская · Мой станок/)
  for (const call of fake.mock.calls) {
    const prompt = JSON.parse(call.arguments[1].body).messages[0].content
    assert.match(prompt, /Мастерская · Мой станок.*[Нн]апечатать/)
    assert.doesNotMatch(prompt, /machine-0|studio/)
  }
})

test('Print targets respect paper, explicit places and ambiguous or absent printers', async (t) => {
  const db = family(t)
  savedPlaces(db)
  const print = (title, place = 'home') => ({ title, who: 'self', place })
  let missions = [print('Напечатать фигурку')]
  const receive = telegramUpdates(
    db,
    async () => {},
    base,
    async () => ({ missions }),
  )
  await receive(event(1, 'Печать'))
  assert.equal(listMissions(db)[0].place.name, 'Дом')
  addPrinters(db, 8, 'Первый', 'Второй')
  missions = [print('Распечатать деталь'), print('Напечатать брелок', 'Мастерская · Второй')]
  await receive(event(2, 'Две задачи'))
  const find = (title) => listMissions(db).find((m) => m.title === title)
  assert.equal(find('Распечатать деталь').place.name, 'Дом')
  assert.equal(find('Напечатать брелок').inside.object, 'machine-1')
  addPrinters(db, 9, 'Принтер')
  missions = [
    print('Распечатать звёздочки на бумаге'),
    print('Напечатать деталь', 'my_work'),
    print('Напечатать держатель на 3Д-принтере'),
  ]
  await receive(event(3, 'Ещё три'))
  assert.equal(find(missions[0].title).place.name, 'Дом')
  assert.equal(find(missions[1].title).place.name, 'Маяк')
  assert.equal(find(missions[2].title).inside.object, 'machine-0')
  assert.equal(find(missions[2].title).inside.version, 9)
  missions = [
    print('Распечатать документы'),
    { ...print('Напечатать фигурку на 3D-принтере'), note: 'Заказать в копицентре' },
    print('Напечатать украшения', null),
  ]
  await receive(event(4, 'Другие задания'))
  for (const { title } of missions) assert.equal(find(title).inside, null)
  assert.equal(find(missions[2].title).place, null)
})

test('Only explicit mentions by the author unlock their own personal places across follow-ups', async (t) => {
  const db = family(t)
  savedPlaces(db)
  const prompts = []
  const receive = telegramUpdates(db, async () => {}, base, chatParser(config))
  const answers = [
    { question: 'Кто идёт в Бег?' },
    { missions: ['Север', 'Бег', 'Юг'].map((place) => ({ title: place, who: 'partner', place })) },
    { missions: [{ title: 'Иду', who: 'self', place: 'Север' }] },
  ]
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    prompts.push(JSON.parse(options.body).messages[0].content)
    return Response.json({ choices: [{ message: { content: JSON.stringify(answers.shift()) } }] })
  })
  await receive(event(1, 'Забеги в «север»'))
  await receive(event(2, 'Ты'))
  await receive(event(3, 'Иду в Север', 88234))
  for (const prompt of prompts.slice(0, 2)) {
    assert.match(prompt, /Север/)
    assert.doesNotMatch(prompt, /Бег|Юг/)
  }
  assert.match(prompts[2], /"self":"Алёна"/)
  assert.doesNotMatch(prompts[2], /Север|Бег|Юг/)
  assert.deepEqual(
    listMissions(db)
      .filter((m) => m.place)
      .map((m) => m.place.name),
    ['Север'],
  )
})

test('Chat resolves work relative to the sender, actionable objects and home without a plan', async (t) => {
  const db = family(t)
  savedPlaces(db)
  let targets = ['my_work', 'partner_work', 'Кухня · Кофемашина']
  const receive = telegramUpdates(
    db,
    async () => {},
    base,
    async () => ({
      missions: targets.map((place) => ({ place, title: place, who: 'self' })),
    }),
  )
  await receive(event(1, 'Дела', 88234))
  targets = ['Кухня · Секретный стол', 'Сквер']
  await receive(event(2, 'Ещё'))
  const find = (title) => listMissions(db).find((m) => m.title === title)
  assert.equal(find('my_work').place.name, 'Орбита')
  assert.equal(find('partner_work').place.name, 'Маяк')
  assert.equal(find('Кухня · Кофемашина').inside.object, 'espresso')
  assert.equal(find('Кухня · Секретный стол').inside, null)
  assert.equal(find('Сквер').place.name, 'Сквер')
  db.prepare('INSERT INTO layouts VALUES(8,?)').run('{"floors":[]}')
  targets = ['home']
  await receive(event(3, 'Дома'))
  assert.equal(find('home').place.name, 'Дом')
})

test('Chat respects an explicit reminder and optional items and cannot select a deleted place', async (t) => {
  const db = family(t)
  savedPlaces(db)
  const receive = telegramUpdates(
    db,
    async () => {},
    base,
    async () => {
      db.prepare('DELETE FROM favorites WHERE owner=1').run()
      return {
        missions: [
          {
            who: 'partner',
            title: 'Покупки',
            type: 'shopping',
            place: 'Север',
            due: '2098-01-02T18:30:00+03:00',
            lead: 10,
            items: ['Хлеб', { name: 'Чай', optional: true, done: true }],
          },
        ],
      }
    },
  )
  await receive(event(1, 'Купи в «Север» хлеб и по возможности чай, напомни за 10 минут'))
  const [m] = listMissions(db)
  assert.equal(m.place, null)
  assert.equal(m.reminder, m.due - 600000)
  assert.deepEqual(m.items, [
    { name: 'Хлеб', optional: false, done: false },
    { name: 'Чай', optional: true, done: false },
  ])
})

const pickup = {
  who: 'self',
  title: 'Забрать заказ',
  type: 'parcel',
  note: 'Взять паспорт, заказ 1234567890',
  due: '2098-01-02T20:10:00+03:00',
  search: { name: 'СДЭК', street: 'Новочеркасский проспект', house: '33' },
}
function branch(house, lng = 30.41) {
  return {
    geometry: { type: 'Point', coordinates: [lng, 59.93] },
    properties: {
      name: 'СДЭК',
      city: 'Санкт-Петербург',
      street: 'Новочеркасский проспект',
      housenumber: house,
    },
  }
}
const pickupText =
  'Мне забрать заказ 1234567890 в сдеке на новочеркасском 33 к, взять паспорт, завтра в 20:10'

test('An omitted building suffix needs confirmation, with no second model call or duplicate batch', async (t) => {
  const db = family(t)
  db.prepare("INSERT INTO places VALUES ('home',?)").run(
    JSON.stringify({ name: 'Дом', lat: 59.929876, lng: 30.419876 }),
  )
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ features: [branch('33 к3'), branch('333', 30.5)] }),
  )
  const parse = t.mock.fn(async () => ({ missions: [pickup, { who: 'self', title: 'Проверить почту' }] }))
  const send = t.mock.fn(async () => {})
  const receive = telegramUpdates(db, send, base, parse)
  await receive(event(1, pickupText))
  assert.equal(listMissions(db).length, 0)
  const url = new URL(fetch.mock.calls[0].arguments[0])
  assert.equal(url.origin, 'https://photon.komoot.io')
  assert.equal(url.searchParams.get('q'), 'Новочеркасский проспект 33')
  assert.equal(url.searchParams.get('lat'), '59.9')
  assert.equal(url.searchParams.get('lon'), '30.4')
  assert.doesNotMatch(decodeURIComponent(url.href), /паспорт|заказ|1234567890|77123|59\.929876|30\.419876/)
  const question = send.mock.calls[0].arguments[1]
  assert.match(question, /33 к3/)
  assert.doesNotMatch(question, /333|1234567890/)
  const restart = telegramUpdates(db, send, base, parse)
  await restart(event(2, 'да'))
  await restart(event(2, 'да'))
  assert.equal(parse.mock.calls.length, 1)
  assert.equal(fetch.mock.calls.length, 1)
  assert.equal(listMissions(db).length, 2)
  const m = listMissions(db).find((m) => m.type === 'parcel')
  assert.equal(m.place.lng, 30.41)
  assert.equal(m.note, pickup.note)
  assert.equal(m.due, Date.parse(pickup.due))
  assert.match(send.mock.calls[1].arguments[1], /33 к3/)
})

test('An explicit street and building override a saved chain. Only verified Photon coordinates are used', async (t) => {
  const db = family(t)
  db.prepare("INSERT INTO places VALUES ('home',?)").run(
    JSON.stringify({ name: 'Дом', lat: 59.93, lng: 30.42 }),
  )
  const m = { ...pickup, place: 'Ozon', search: { ...pickup.search, house: '33к3', lat: 0, lng: 0 } }
  const parse = async () => ({ missions: [m] })
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ features: [branch('33 к1', 30.42), branch('33 к3')] }),
  )
  await telegramUpdates(db, async () => {}, base, parse)(event(1, pickupText.replace('33 к', '33 корпус 3')))
  const [task] = listMissions(db)
  assert.equal(task.place.name, task.place.address)
  assert.match(task.place.address, /33 к3/)
  assert.equal(task.place.lng, 30.41)
})

test('A full address resolves a building without querying or matching the pharmacy name', async (t) => {
  const db = family(t)
  db.prepare("INSERT INTO places VALUES ('home',?)").run(
    JSON.stringify({ name: 'Дом', lat: 59.93, lng: 30.42 }),
  )
  const building = branch('43/17')
  delete building.properties.name
  building.properties.osm_key = 'building'
  const atm = branch('43/17', 30.412)
  Object.assign(atm.properties, { name: 'Банкомат', osm_key: 'amenity' })
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ features: [atm, building] }))
  const search = { name: 'Аптека Столички', street: 'Новочеркасский проспект', house: '43/17А' }
  const parse = async () => ({ missions: [{ ...pickup, type: 'pharmacy', title: 'В аптеку', search }] })
  const receive = telegramUpdates(db, async () => {}, base, parse)
  await receive(event(1, 'Мне в столлички на Новочеркасском 43/17А'))
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(
    new URL(fetch.mock.calls[0].arguments[0]).searchParams.get('q'),
    'Новочеркасский проспект 43/17',
  )
  const [m] = listMissions(db)
  assert.equal(m.place.lng, 30.41)
  assert.equal(m.place.name, 'Новочеркасский проспект 43/17, Санкт-Петербург')
  assert.equal(m.type, 'pharmacy')
  assert.equal(m.due, Date.parse(pickup.due))
  search.house = '43/17Б'
  await receive(event(2, 'Мне в аптеку на Новочеркасском 43/17Б'))
  assert.equal(listMissions(db).length, 1)
})

test('Ambiguous pickup choices are local and selectable by number. An address correction stays in context', async (t) => {
  const db = family(t)
  const parse = t.mock.fn(async () => ({ missions: [pickup] }))
  const fake = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ features: [branch('33 к1'), branch('33 к3', 30.42)] }),
  )
  const send = t.mock.fn(async () => {})
  const receive = telegramUpdates(db, send, base, parse)
  await receive(event(1, pickupText))
  assert.equal(listMissions(db).length, 0)
  await receive(event(2, '2'))
  assert.equal(listMissions(db)[0].place.lng, 30.42)
  await receive(event(3, pickupText))
  fake.mock.mockImplementationOnce(async () => Response.json({ features: [] }))
  await receive(event(4, 'Другая улица'))
  const turns = parse.mock.calls.at(-1).arguments[0]
  assert.equal(turns[0].content, pickupText)
  assert.doesNotMatch(JSON.stringify(turns), /30\.42|33 к3|Санкт-Петербург/)
  assert.equal(listMissions(db).length, 1)
  await receive(event(5, 'без места'))
  assert.equal(listMissions(db).length, 2)
})

test('Unsafe queries and search failures never silently create an unlocated mission', async (t) => {
  const db = family(t)
  const fake = t.mock.method(globalThis, 'fetch', async () => new Response('private debug', { status: 503 }))
  const send = t.mock.fn(async () => {})
  let mission = { ...pickup, search: { name: 'СДЭК паспорт 1234567890' } }
  const receive = telegramUpdates(db, send, base, async () => ({ missions: [mission] }))
  await receive(event(1, pickupText))
  assert.equal(fake.mock.calls.length, 0)
  assert.match(send.mock.calls[0].arguments[1], /адрес/i)
  mission = pickup
  await receive(event(2, 'Новочеркасский 33'))
  assert.equal(fake.mock.calls.length, 1)
  assert.match(send.mock.calls[1].arguments[1], /недоступен/)
  assert.doesNotMatch(send.mock.calls[1].arguments[1], /private debug/)
  await receive(event(3, '/cancel'))
  assert.equal(listMissions(db).length, 0)
})

test('A slow model shows progress once and replaces it with the receipt even on a webhook retry', async (t) => {
  const db = family(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const parse = t.mock.fn(async () => {
    started.resolve()
    return finish.promise
  })
  const send = messenger('test:local', base)
  const fake = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ ok: true, result: { message_id: 45 } }),
  )
  const receive = telegramUpdates(db, send, base, parse)
  const delivery = receive(event(1, 'Забери заказ'))
  await started.promise
  const retry = receive(event(1, 'Забери заказ'))
  t.mock.timers.tick(2500)
  assert.equal(fake.mock.calls.length, 1)
  const status = fake.mock.calls[0].arguments[1].body
  assert.match(status.get('text'), /Разбираю/)
  assert.equal(status.has('reply_markup'), false)
  assert.equal(listMissions(db).length, 0)
  finish.resolve({ missions: [parcel] })
  await Promise.all([delivery, retry])
  assert.equal(fake.mock.calls.length, 2)
  assert.equal(parse.mock.calls.length, 1)
  assert.equal(listMissions(db).length, 1)
  const [url, { body }] = fake.mock.calls[1].arguments
  assert.match(url, /editMessageText$/)
  assert.equal(body.get('message_id'), '45')
  assert.match(body.get('text'), /Миссия создана/)
  assert.match(body.get('reply_markup'), /mission=1/)
})

test('A fenced JSON plan from Gemma is handled without accepting prose or model coordinates', async (t) => {
  const db = family(t)
  const fake = t.mock.method(globalThis, 'fetch', async () => Response.json({ features: [branch('33 к3')] }))
  const plan = JSON.stringify({
    missions: [{ ...pickup, search: { name: 'СДЭК', street: 'Новочеркасский', house: '33к' } }],
  })
  fake.mock.mockImplementationOnce(async () =>
    Response.json({ choices: [{ message: { content: '```json\n' + plan + '\n```' } }] }),
  )
  const send = t.mock.fn(async () => {})
  const receive = telegramUpdates(db, send, base, chatParser(config))
  await receive(event(1, pickupText))
  assert.match(send.mock.calls[0].arguments[1], /33 к3/)
  await receive(event(2, '1'))
  assert.equal(listMissions(db)[0].place.lng, 30.41)
  fake.mock.mockImplementationOnce(async () =>
    Response.json({ choices: [{ message: { content: 'Here is your plan: ' + plan } }] }),
  )
  await receive(event(3, pickupText))
  assert.equal(listMissions(db).length, 1)
  assert.equal(fake.mock.calls.length, 3)
})

test('An out-of-range option and an incomplete address correction keep the mission pending', async (t) => {
  const db = family(t)
  const fake = t.mock.method(globalThis, 'fetch', async () => Response.json({ features: [branch('33 к3')] }))
  const parse = t.mock.fn(async () => ({ missions: [{ ...pickup, search: null }] }))
  parse.mock.mockImplementationOnce(async () => ({ missions: [pickup] }))
  const receive = telegramUpdates(db, async () => {}, base, parse)
  await receive(event(1, pickupText))
  await receive(event(2, '2'))
  assert.equal(parse.mock.calls.length, 1)
  await receive(event(3, 'В другом месте'))
  assert.equal(listMissions(db).length, 0)
  assert.equal(fake.mock.calls.length, 1)
  await receive(event(4, 'без места'))
  assert.equal(listMissions(db).length, 1)
  assert.equal(listMissions(db)[0].place, null)
})

test('Model timeout replaces progress and a deleted progress message does not lose the result', async (t) => {
  const db = family(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const parse = async () => {
    started.resolve()
    return finish.promise
  }
  const send = t.mock.fn(async () => ({ message_id: 24 }))
  send.mock.mockImplementationOnce(async () => ({ message_id: 22 }))
  send.mock.mockImplementationOnce(async () => {
    throw Object.assign(Error('deleted'), { status: 400 })
  }, 1)
  const receive = telegramUpdates(db, send, base, parse)
  const delivery = receive(event(1, 'Дело'))
  await started.promise
  t.mock.timers.tick(2500)
  finish.reject(new DOMException('timeout', 'TimeoutError'))
  await delivery
  assert.equal(send.mock.calls.length, 3)
  assert.equal(send.mock.calls[1].arguments[4].message_id, 22)
  assert.match(send.mock.calls[2].arguments[1], /5 минут/)
  assert.equal(listMissions(db).length, 0)
})
