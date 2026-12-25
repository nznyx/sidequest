import test from 'node:test'
import assert from 'node:assert/strict'
import { app } from '../server/app.js'
import { openDB } from '../server/db.js'
import { createMission, changeMission } from '../server/missions.js'
import { messenger, notify, telegramUpdates, webhookSecret } from '../server/telegram.js'
import { configureWebhook } from '../server/webhook.js'

const token = 'test:local'
const publicUrl = 'https://missions.example.org'
const path = '/api/telegram/webhook'
const update = {
  update_id: 23,
  message: { chat: { type: 'private', id: 72 }, from: { id: 72 }, text: '/start' },
}
const localFetch = globalThis.fetch

async function listen(t, options, db = openDB(':memory:')) {
  const server = app(db, options)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.close()
    db.close()
  })
  const base = 'http://127.0.0.1:' + server.address().port
  return (key, body = update, route = path) =>
    localFetch(base + route, {
      method: 'POST',
      headers: {
        'content-type': 'application/json; charset=utf-8',
        ...(key && { 'X-Telegram-Bot-Api-Secret-Token': key }),
      },
      body: JSON.stringify(body),
    })
}

test('Registration and authenticated private /start use one Mini App address without a browser session', async (t) => {
  const post = await listen(t, { token, publicUrl, send: messenger(token, publicUrl) })
  const telegram = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.method, 'POST')
    assert.ok(url.startsWith('https://api.telegram.org/bot' + token + '/'))
    return Response.json({ ok: true, result: url.endsWith('/getWebhookInfo') ? { url: '' } : true })
  })
  const log = await configureWebhook('set', token, publicUrl)
  const [url, options] = telegram.mock.calls[1].arguments
  assert.ok(url.endsWith('/setWebhook'))
  const { url: callback, allowed_updates, secret_token: key } = JSON.parse(options.body)
  assert.equal(callback, publicUrl + path)
  assert.deepEqual(allowed_updates, ['message', 'callback_query'])
  assert.match(key, /^[a-f0-9]{64}$/)
  assert.ok(!log.includes(token) && !log.includes(key))
  assert.equal((await post(null)).status, 403)
  assert.equal((await post(webhookSecret(token, 'https://other.example.org'))).status, 403)
  assert.equal((await post(key, {}, '/api/telegram')).status, 403)
  assert.equal((await post(key, {})).status, 400)
  for (const message of [
    { ...update.message, text: '/starter' },
    { ...update.message, chat: { type: 'group', id: -1 } },
  ]) {
    assert.equal((await post(key, { ...update, message })).status, 200)
  }
  assert.equal(telegram.mock.callCount(), 2)
  assert.deepEqual(await (await post(key)).json(), { ok: true })
  const [method, { body }] = telegram.mock.calls[2].arguments
  assert.ok(method.endsWith('/sendMessage'))
  assert.equal(body.get('chat_id'), '72')
  assert.equal(JSON.parse(body.get('reply_markup')).inline_keyboard[0][0].web_app.url, publicUrl + '/')
  assert.equal((await post(key)).status, 200)
  assert.equal(telegram.mock.callCount(), 3)
})

test('Only an authenticated webhook can start a chat mission. The second message answers the current question', async (t) => {
  const db = openDB(':memory:')
  db.exec("INSERT INTO users(login,name,password,telegram) VALUES ('a','Макс','',72), ('b','Катя','',74)")
  const parseChat = t.mock.fn(async () => ({
    missions: [{ title: 'Купить хлеб', who: 'partner', type: 'shopping' }],
  }))
  parseChat.mock.mockImplementationOnce(async () => ({ question: 'Кто купит хлеб?' }))
  const send = t.mock.fn(async () => {})
  const post = await listen(t, { token, publicUrl, send, parseChat }, db)
  const key = webhookSecret(token, publicUrl)
  const first = { ...update, message: { ...update.message, text: 'Купить хлеб' } }
  assert.equal((await post('invalid', first)).status, 403)
  assert.equal(parseChat.mock.calls.length, 0)
  assert.equal((await post(key, first)).status, 200)
  assert.equal(send.mock.calls[0].arguments[1], 'Кто купит хлеб?')
  assert.equal(db.prepare('SELECT count(*) n FROM missions').get().n, 0)
  const second = { update_id: 24, message: { ...update.message, text: 'Катя' } }
  assert.equal((await post(key, second)).status, 200)
  assert.equal((await post(key, second)).status, 200)
  assert.equal(parseChat.mock.calls.length, 2)
  assert.equal(send.mock.calls[1].arguments[2], 1)
  const rows = db.prepare('SELECT * FROM missions').all()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].author, 1)
  assert.equal(rows[0].assignee, 2)
  assert.equal(rows[0].announced, null)
  assert.equal(db.prepare('SELECT count(*) n FROM telegram_dialogs').get().n, 0)
})

test('No webhook in demo or without a bot', async (t) => {
  for (const options of [{ demo: true, token, publicUrl, send: async () => {} }, { publicUrl }]) {
    const post = await listen(t, options)
    assert.equal((await post(webhookSecret(token, publicUrl))).status, 404)
  }
})

test('Retries share delivery, survive a handler restart and allow out-of-order updates', async (t) => {
  const db = openDB(':memory:')
  t.after(() => db.close())
  const send = t.mock.fn(async () => {})
  const receive = telegramUpdates(db, send)
  send.mock.mockImplementationOnce(async () => {
    throw Error('offline')
  })
  await assert.rejects(receive(update), /offline/)
  await Promise.all([receive(update), receive(update)])
  const restarted = telegramUpdates(db, send)
  await restarted(update)
  assert.equal(send.mock.callCount(), 2)
  await restarted({ ...update, update_id: 22 })
  assert.equal(send.mock.callCount(), 3)
})

test('Webhook management checks the configured address and keeps Telegram credentials out of errors', async (t) => {
  const telegram = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ ok: true, result: { url: 'https://other.example.org/old' } }),
  )
  await assert.rejects(configureWebhook('set', token, 'http://example.org'), /HTTPS/)
  assert.equal(telegram.mock.callCount(), 0)
  for (const action of ['set', 'delete'])
    await assert.rejects(configureWebhook(action, token, publicUrl), /другой адрес/)
  assert.equal(telegram.mock.callCount(), 2)
  telegram.mock.mockImplementation(async () =>
    Response.json({ ok: true, result: { url: publicUrl + path, pending_update_count: 2 } }),
  )
  assert.match(await configureWebhook('status', token, publicUrl), /В очереди 2/)
  await configureWebhook('delete', token, publicUrl)
  assert.ok(telegram.mock.calls.at(-1).arguments[0].endsWith('/deleteWebhook'))
  telegram.mock.mockImplementationOnce(async () => {
    throw Error('connection to bot' + token)
  })
  await assert.rejects(configureWebhook('set', token, publicUrl), {
    message: 'Не удалось подключиться к Telegram.',
  })
})

test('A Telegram tap finishes only the delivered mission and checks the current shopping list', async (t) => {
  const db = openDB(':memory:')
  db.exec("INSERT INTO users(login,name,password,telegram) VALUES ('a','Макс','',72), ('b','Катя','',74)")
  const send = messenger(token, publicUrl)
  const post = await listen(t, { token, publicUrl, send }, db)
  const key = webhookSecret(token, publicUrl)
  const telegram = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ ok: true, result: { message_id: 101 } }),
  )
  const task = { title: 'Покупки', assignee: 2, type: 'shopping' }
  const id = createMission(db, 1, { ...task, items: [{ name: 'Хлеб' }, { name: 'Чай', optional: true }] })
  await notify(db, send)
  const keyboard = JSON.parse(telegram.mock.calls[0].arguments[1].body.get('reply_markup')).inline_keyboard
  assert.deepEqual(keyboard[1], [{ text: 'Выполнить миссию', callback_data: 'finish:' + id }])
  const message = { chat: { id: 74, type: 'private' }, message_id: 101 }
  const tap = (update_id, extra = {}) => ({
    update_id,
    callback_query: {
      id: String(update_id),
      from: { id: 74 },
      message,
      data: keyboard[1][0].callback_data,
      ...extra,
    },
  })
  const press = async (...args) => (await post(key, tap(...args))).json()
  const other = createMission(db, 1, task)
  assert.equal((await post('invalid', tap(1))).status, 403)
  for (const extra of [
    { from: { id: 72 } },
    { message: { ...message, chat: { id: 74, type: 'group' } } },
    { message: { ...message, message_id: 102 } },
    { data: 'finish:' + other },
  ])
    assert.match((await press(2, extra)).text, /недоступна/)
  assert.deepEqual(await press(3), {
    method: 'answerCallbackQuery',
    callback_query_id: '3',
    show_alert: true,
    text: 'Отметьте обязательные пункты. Откройте миссию в приложении.',
  })
  changeMission(db, 2, { id, action: 'toggle', index: 0, version: 1 })
  await press(3)
  assert.equal(db.prepare('SELECT count(*) n FROM missions WHERE finished IS NULL').get().n, 2)
  assert.deepEqual(await press(4), {
    method: 'answerCallbackQuery',
    callback_query_id: '4',
    show_alert: false,
    text: '✓ Миссия выполнена',
  })
  assert.match((await press(4)).text, /уже выполнена/)
  assert.equal(db.prepare("SELECT version FROM missions WHERE status='done'").get().version, 3)
})

test('Only eligible chat receipts and reminders can finish a mission', async (t) => {
  const db = openDB(':memory:')
  db.exec("INSERT INTO users(login,name,password,telegram) VALUES ('a','Макс','',72), ('b','Катя','',74)")
  t.after(() => db.close())
  let number = 0
  const telegram = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ ok: true, result: { message_id: ++number } }),
  )
  const send = messenger(token, publicUrl)
  const receive = telegramUpdates(db, send, publicUrl, async () => ({
    missions: [{ title: 'Покупки', type: 'shopping', who }],
  }))
  const keyboard = () =>
    JSON.parse(telegram.mock.calls.at(-1).arguments[1].body.get('reply_markup')).inline_keyboard
  let who
  const press = (data) =>
    receive({
      update_id: 100 + number,
      callback_query: {
        id: String(number),
        from: { id: 72 },
        message: { chat: update.message.chat, message_id: number },
        data,
      },
    })
  for (who of ['self', 'together', 'partner']) {
    await receive({ update_id: number + 1, message: { ...update.message, text: 'Купить хлеб' } })
    if (who === 'partner') assert.equal(keyboard().length, 1)
    else assert.equal((await press(keyboard()[1][0].callback_data)).text, '✓ Миссия выполнена')
  }
  const now = Date.now()
  await notify(db, send, now)
  const id = createMission(
    db,
    1,
    { title: 'Купить воду', type: 'shopping', assignee: 1, due: now + 3600000, lead: 30 },
    now,
  )
  await notify(db, send, now + 1800000)
  assert.equal(keyboard()[1][0].callback_data, 'finish:' + id)
  assert.equal((await press(keyboard()[1][0].callback_data)).text, '✓ Миссия выполнена')
  assert.equal(db.prepare("SELECT count(*) n FROM missions WHERE status='done'").get().n, 3)
})
