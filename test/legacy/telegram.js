import { createHmac, timingSafeEqual } from 'node:crypto'
import { observe } from './monitoring.js'
import { chatReply } from './chat.js'
import { deadlineText } from '../../server/notification.ts'
import { changeMission, check, transaction } from './missions.js'
import { notifications } from './settings.js'

export const webhookPath = '/api/telegram/webhook'

export function botToken({ TELEGRAM_ENABLED, BOT_TOKEN }) {
  if (TELEGRAM_ENABLED === 'false') return
  if (TELEGRAM_ENABLED && TELEGRAM_ENABLED !== 'true')
    throw Error('TELEGRAM_ENABLED должен быть true или false.')
  if (TELEGRAM_ENABLED === 'true' && !BOT_TOKEN) throw Error('Задайте BOT_TOKEN.')
  return BOT_TOKEN
}

// Keep the bot token out of the callback URL and inbound HTTP headers.
export function webhookSecret(token, publicUrl) {
  return createHmac('sha256', token)
    .update('sidequest:webhook:' + new URL(publicUrl).origin)
    .digest('hex')
}

export function checkWebhook(header, secret) {
  check(
    typeof header === 'string' &&
      /^[a-f0-9]{64}$/.test(header) &&
      timingSafeEqual(Buffer.from(header), Buffer.from(secret)),
    'Недоступно.',
    403,
  )
}

// Older releases did not store outbound message IDs. Only trust a direct reply
// to this bot's original announcement in the current assignee's private chat.
function linkAnnouncement(db, chat, reply, publicUrl) {
  const url = reply?.reply_markup?.inline_keyboard?.[0]?.[0]?.web_app?.url
  const mission = Number(url?.match(/\?mission=(\d+)$/)?.[1])
  if (
    !Number.isSafeInteger(mission) ||
    !publicUrl ||
    url !== new URL('?mission=' + mission, publicUrl).href ||
    reply.chat?.id !== chat ||
    !reply.from?.is_bot ||
    reply.forward_origin ||
    reply.via_bot ||
    !Number.isSafeInteger(reply.message_id) ||
    reply.message_id <= 0 ||
    !/^(Новая миссия|Планы вдвоём) · /.test(reply.caption || reply.text)
  )
    return false
  return (
    db
      .prepare(
        `INSERT INTO telegram_messages(mission,chat,message_id,photo,pending)
    SELECT m.id,u.telegram,?,?,m.version FROM missions m JOIN users u ON u.id=m.assignee
    WHERE m.id=? AND u.telegram=? AND m.finished IS NULL AND m.author<>m.assignee AND m.announced IS NOT NULL
    ON CONFLICT(mission) DO UPDATE SET pending=excluded.pending
    WHERE chat=excluded.chat AND message_id=excluded.message_id`,
      )
      .run(reply.message_id, Number(!!reply.photo), mission, chat).changes > 0
  )
}

function rememberAction(db, chat, mission, sent) {
  if (sent?.message_id > 0)
    db.prepare(
      'INSERT OR REPLACE INTO telegram_actions(chat,message_id,mission) SELECT telegram,?,? FROM users WHERE telegram=?',
    ).run(sent.message_id, mission, chat)
}

// Reply directly in the webhook response, without waiting behind a model request.
function finishCallback(db, query, updateId) {
  const answer = (text, show_alert = false) => ({
    method: 'answerCallbackQuery',
    callback_query_id: query.id,
    text,
    show_alert,
  })
  const unavailable = () => answer('Кнопка больше недоступна. Откройте миссию в приложении.', true)
  const { message, from, data } = query
  const chat = message?.chat?.id
  const id = Number(typeof data === 'string' && data.match(/^finish:(\d+)$/)?.[1])
  if (
    !Number.isSafeInteger(id) ||
    id <= 0 ||
    !Number.isSafeInteger(chat) ||
    chat <= 0 ||
    message.chat.type !== 'private' ||
    from?.id !== chat ||
    from.is_bot ||
    message.forward_origin ||
    message.via_bot ||
    !Number.isSafeInteger(message.message_id) ||
    message.message_id <= 0
  )
    return unavailable()
  return transaction(db, () => {
    // Never trust a client-supplied mission ID on its own. A checklist may have
    // changed since delivery, so apply the normal finish rules to the current row.
    const row = db
      .prepare(
        `
      SELECT u.id AS user, m.version, m.status FROM users u JOIN missions m ON m.id=?
      WHERE u.telegram=? AND (u.id=m.assignee OR (u.id=m.author AND json_extract(m.details,'$.together')))
      AND EXISTS (
        SELECT 1 FROM telegram_messages WHERE mission=m.id AND chat=u.telegram AND message_id=?
        UNION ALL SELECT 1 FROM telegram_actions WHERE mission=m.id AND chat=u.telegram AND message_id=?
      )`,
      )
      .get(id, chat, message.message_id, message.message_id)
    if (!row) return unavailable()
    if (row.status === 'done') return answer('Миссия уже выполнена.')
    if (row.status === 'cancelled') return unavailable()
    // A redelivery of a blocked tap must not finish the mission after the list changes.
    const now = Date.now()
    const saved = db.prepare('INSERT OR IGNORE INTO telegram_updates VALUES (?,?)').run(updateId, now)
    if (!saved.changes) return answer('Нажатие уже обработано.')
    db.prepare('DELETE FROM telegram_updates WHERE received < ?').run(now - 48 * 3600000)
    try {
      changeMission(db, row.user, { id, version: row.version, action: 'finish' })
      return answer('✓ Миссия выполнена')
    } catch (error) {
      if (error.status === 400) return answer(error.message + ' Откройте миссию в приложении.', true)
      throw error
    }
  })
}

export function telegramUpdates(db, send, publicUrl, parseChat) {
  const pending = new Map()
  const chats = new Map()
  async function receipt(chat, reply, original) {
    const finish =
      !!reply.mission &&
      !!db
        .prepare(
          `
      SELECT 1 FROM missions m JOIN users u ON u.telegram=?
      WHERE m.id=? AND m.finished IS NULL AND
      (u.id=m.assignee OR (u.id=m.author AND json_extract(m.details,'$.together')))`,
        )
        .get(chat, reply.mission)
    const sent = await send(chat, reply.text, reply.mission, null, { ...original, finish })
    if (finish) rememberAction(db, chat, reply.mission, sent)
  }
  async function respond(id, chat, message, text) {
    const done = db.prepare('SELECT 1 FROM telegram_updates WHERE id=?').get(id)
    if (done) {
      // Retry the receipt, never the model call or creation, even after a restart.
      const reply = db
        .prepare(
          `SELECT text,mission FROM telegram_replies r JOIN users u ON u.id=r.user
        WHERE r.id=? AND u.telegram=?`,
        )
        .get(id, chat)
      if (!reply) return
      await receipt(chat, reply)
    } else if (text === '/sync') {
      if (!linkAnnouncement(db, chat, message.reply_to_message, publicUrl))
        await send(chat, 'Отправьте /sync в ответ на исходную карточку активной миссии, назначенной вам.')
    } else if (/^\/start(?:@[a-zA-Z0-9_]+)?(?:\s|$)/.test(text)) {
      await send(
        chat,
        'Войдите в Sidequest через кнопку ниже. Пишите обычным текстом, чтобы создать, найти, изменить или выполнить миссию. Можно ответить «Готово» на карточку. При поиске провайдер получит до 10 активных миссий с заметками и списками покупок без файлов. Провайдер получит диалог, имена обоих участников, названия комнат, техники, рабочих мест и общих точек. Личные точки учитываются только при упоминании вами. Для поиска на карте Photon получит название или адрес и примерный район. Выбранное место увидит исполнитель. Для отмены отправьте /cancel. Уведомления можно настроить в профиле.',
      )
    } else {
      if (text.startsWith('/') && text !== '/cancel') return
      // A retry shares this same delivery. Fast replies never flash a placeholder.
      let progress, reply
      const timer = setTimeout(() => {
        progress = send(chat, 'Разбираю поручение… Это может занять до пяти минут.', null, null, {
          progress: true,
        }).catch(() => null)
      }, 2000)
      try {
        reply = await chatReply(db, parseChat, chat, id, text, message.reply_to_message)
      } finally {
        clearTimeout(timer)
      }
      const original = await progress
      if (original?.message_id) {
        try {
          await receipt(chat, reply, original)
        } catch (error) {
          if (error.status !== 400) throw error
          await receipt(chat, reply)
        }
      } else await receipt(chat, reply)
    }
    const now = Date.now()
    db.prepare('INSERT OR IGNORE INTO telegram_updates VALUES (?,?)').run(id, now)
    db.prepare('DELETE FROM telegram_replies WHERE id=?').run(id)
    db.prepare('DELETE FROM telegram_updates WHERE received < ?').run(now - 48 * 3600000)
  }
  return async ({ update_id: id, message, callback_query }) => {
    check(Number.isSafeInteger(id) && id >= 0, 'Нет номера обновления.')
    if (callback_query) {
      check(typeof callback_query.id === 'string' && callback_query.id, 'Нет номера нажатия.')
      return finishCallback(db, callback_query, id)
    }
    if (
      message?.chat?.type !== 'private' ||
      message.from?.is_bot ||
      typeof message.text !== 'string' ||
      !message.text.trim() ||
      message.forward_origin ||
      message.via_bot
    )
      return
    const chat = message.chat.id
    check(Number.isSafeInteger(chat) && chat > 0 && message.from?.id === chat, 'Неверный чат.')
    if (pending.has(id)) return pending.get(id)
    // A follow-up must see the previous turn. Other chats can proceed independently.
    const delivery = (chats.get(chat) || Promise.resolve())
      .catch(() => {})
      .then(() => respond(id, chat, message, message.text.trim()))
      .finally(() => {
        pending.delete(id)
        if (chats.get(chat) === delivery) chats.delete(chat)
      })
    pending.set(id, delivery)
    chats.set(chat, delivery)
    return delivery
  }
}

export function telegramId(data, token, now = Date.now()) {
  check(typeof data === 'string', 'Нет данных Telegram.', 403)
  const params = new URLSearchParams(data)
  const hash = params.get('hash')
  params.delete('hash')
  params.sort()
  const payload = [...params].map(([key, value]) => key + '=' + value).join('\n')
  const secret = createHmac('sha256', 'WebAppData').update(token).digest()
  const expected = createHmac('sha256', secret).update(payload).digest()
  check(
    /^[a-f0-9]{64}$/.test(hash) && timingSafeEqual(Buffer.from(hash, 'hex'), expected),
    'Откройте приложение через меню вашего бота.',
    403,
  )
  const age = now / 1000 - Number(params.get('auth_date'))
  check(age >= -30 && age < 600, 'Закройте приложение и откройте его заново из Telegram.', 403)
  const user = JSON.parse(params.get('user') || 'null')
  check(Number.isSafeInteger(user?.id) && user.id > 0, 'Нет пользователя Telegram.')
  return user.id
}

export function messenger(token, publicUrl) {
  return (...args) => observe('telegram.send', () => send(...args))
  async function send(chat_id, text, id, preview, options = {}) {
    const original = options.message_id ? options : null
    const url = new URL(publicUrl)
    if (id) url.searchParams.set('mission', id)
    const reply_markup = {
      inline_keyboard: [[{ text: id ? 'Открыть миссию' : 'Открыть миссии', web_app: { url: url.href } }]],
    }
    if (id && options.finish !== false)
      reply_markup.inline_keyboard.push([{ text: 'Выполнить миссию', callback_data: 'finish:' + id }])
    const form = new FormData()
    form.set('chat_id', String(chat_id))
    if (!options.progress) form.set('reply_markup', JSON.stringify(reply_markup))
    if (options.replyTo)
      form.set(
        'reply_parameters',
        JSON.stringify({ message_id: options.replyTo, allow_sending_without_reply: false }),
      )
    let method
    if (original) form.set('message_id', String(original.message_id))
    if (options.keyboardOnly) {
      method = 'editMessageReplyMarkup'
    } else if (preview) {
      form.set('photo', new Blob([preview], { type: 'image/jpeg' }), 'mission.jpg')
      if (original) {
        method = 'editMessageMedia'
        form.set('media', JSON.stringify({ type: 'photo', media: 'attach://photo', caption: text }))
      } else {
        method = 'sendPhoto'
        form.set('caption', text)
      }
    } else if (original?.photo) {
      method = 'editMessageCaption'
      form.set('caption', text)
    } else {
      method = original ? 'editMessageText' : 'sendMessage'
      form.set('text', text)
      form.set('link_preview_options', JSON.stringify({ is_disabled: true }))
    }
    if (original?.entities)
      form.set(original.photo ? 'caption_entities' : 'entities', JSON.stringify(original.entities))
    const result = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(15000),
    })
    const data = await result.json()
    if (result.ok && data.ok)
      return { message_id: data.result?.message_id, photo: !!(preview || original?.photo) }
    if (original && result.status === 400 && /message is not modified/i.test(data.description))
      return { message_id: original.message_id, photo: !!(preview || original.photo) }
    // A rejected photo may fall back to text, but an edit must never turn into a new message.
    if (
      preview &&
      result.status === 400 &&
      !/message to edit not found|message can't be edited/i.test(data.description)
    )
      return send(chat_id, text, id, null, options)
    const replyMissing =
      options.replyTo &&
      result.status === 400 &&
      /message to (?:be replied|reply)(?: to)? not found|reply_message_not_found/i.test(data.description)
    throw Object.assign(Error('Telegram недоступен'), { status: result.status, replyMissing })
  }
}

const completedHeading = '✓ Выполнено'

function messageText(details, author, remind, timeZone, done = false) {
  const { title, place, due, together, warmth, inside } = details
  return [
    done
      ? completedHeading
      : remind
        ? together
          ? 'Скоро встреча'
          : 'Скоро срок миссии'
        : (together ? 'Планы вдвоём · ' : 'Новая миссия · ') + author,
    title,
    '+'.repeat(warmth) + '♡  ·  ' + deadlineText({ due, together }, timeZone),
    inside && 'Дом · ' + inside.level + ' этаж · ' + inside.label,
    place?.name,
    place?.address !== place?.name && place?.address,
  ]
    .filter(Boolean)
    .join('\n')
}

function forgetAnnouncement(db, mission, chat, messageId) {
  db.prepare('DELETE FROM telegram_messages WHERE mission=? AND chat=? AND message_id=?').run(
    mission,
    chat,
    messageId,
  )
}

async function updateAnnouncements(db, send, timeZone) {
  const pending = db
    .prepare(
      `SELECT t.mission FROM telegram_messages t JOIN missions m ON m.id=t.mission
    WHERE t.pending>0 OR m.status='done'`,
    )
    .all()
  for (const { mission } of pending) {
    // Re-read the recipient and latest edit after any previous network request.
    const row = db
      .prepare(
        `SELECT t.*, m.details, m.assignee, m.status, a.name, p.jpeg
      FROM telegram_messages t JOIN missions m ON m.id=t.mission
      JOIN users u ON u.id=m.assignee AND u.telegram=t.chat
      JOIN users a ON a.id=m.author LEFT JOIN previews p ON p.mission=m.id
      WHERE t.mission=? AND (m.finished IS NULL OR m.status='done')`,
      )
      .get(mission)
    if (!row) continue
    const forget = () => forgetAnnouncement(db, mission, row.chat, row.message_id)
    let photo = row.photo
    try {
      const done = row.status === 'done'
      if (done || notifications(db, row.assignee).missions) {
        const details = JSON.parse(row.details)
        const original = { message_id: row.message_id, photo: row.photo, finish: !done }
        if (done) {
          original.entities = [
            { type: 'strikethrough', offset: completedHeading.length + 1, length: details.title.length },
          ]
        }
        const result = await send(
          row.chat,
          messageText(details, row.name, false, timeZone, done),
          mission,
          done ? null : row.jpeg,
          original,
        )
        if (done) {
          forget()
          continue
        }
        photo = Number(result?.photo ?? row.photo)
      }
    } catch (error) {
      if (error.status === 400 || error.status === 403) forget()
      else console.warn('Telegram не обновил сообщение для миссии', mission)
      continue
    }
    // An edit committed during delivery must remain pending.
    db.prepare(
      `UPDATE telegram_messages SET photo=?, pending=CASE WHEN pending=? THEN 0 ELSE pending END
      WHERE mission=? AND chat=? AND message_id=?`,
    ).run(photo, row.pending, mission, row.chat, row.message_id)
  }
}

function reminderText({ title, due, together }, now) {
  const minutes = Math.ceil((due - now) / 60000)
  const hours = Math.floor(minutes / 60)
  const remaining = [hours && hours + ' ч', minutes % 60 && (minutes % 60) + ' мин'].filter(Boolean).join(' ')
  return together
    ? 'Напоминаю о встрече «' + title + '». Начало через ' + remaining + '.'
    : 'Напоминаю о миссии «' + title + '». Срок через ' + remaining + '.'
}

export async function notify(db, send, now = Date.now(), timeZone = 'Europe/Moscow') {
  db.prepare('DELETE FROM telegram_dialogs WHERE expires<=?').run(now)
  const rows = db
    .prepare(
      `SELECT m.id, m.details, m.version, m.assignee AS recipient, m.reminder, u.telegram, a.name, 0 AS own
    FROM missions m JOIN users u ON m.assignee=u.id JOIN users a ON m.author=a.id
    WHERE u.telegram IS NOT NULL AND m.finished IS NULL AND
    (m.announced IS NULL OR m.reminder<=?)
    UNION ALL
    SELECT m.id, m.details, m.version, m.author, json_extract(m.details,'$.authorReminder'), a.telegram, a.name, 1
    FROM missions m JOIN users a ON m.author=a.id
    WHERE a.telegram IS NOT NULL AND m.finished IS NULL AND json_extract(m.details,'$.authorReminder')<=?
    ORDER BY 1 DESC`,
    )
    .all(now, now)
  const contacted = new Set()
  for (const row of rows) {
    if (contacted.has(row.telegram)) continue
    const details = JSON.parse(row.details)
    if (details.due && now >= details.due) continue
    const prefs = notifications(db, row.recipient)
    const remind = prefs.reminders && row.reminder && row.reminder <= now
    if (!remind && (row.own || !prefs.missions)) continue
    const current = () =>
      db
        .prepare(
          `SELECT t.message_id FROM missions m JOIN users u ON u.id=?
       LEFT JOIN telegram_messages t ON t.mission=m.id AND t.chat=u.telegram
       WHERE m.id=? AND m.finished IS NULL AND u.telegram=? AND m.version=? AND (m.announced IS NULL OR ?)`,
        )
        .get(row.recipient, row.id, row.telegram, row.version, Number(!!remind))
    const target = current()
    if (!target) continue
    contacted.add(row.telegram)
    try {
      let sent
      let replyTo = remind && target.message_id
      if (replyTo) {
        try {
          sent = await send(row.telegram, reminderText(details, now), row.id, null, { replyTo })
        } catch (error) {
          if (!error.replyMissing) throw error
          forgetAnnouncement(db, row.id, row.telegram, replyTo)
          if (!current() || !notifications(db, row.recipient).reminders) continue
          replyTo = null
        }
      }
      if (!replyTo) {
        const text = messageText(details, row.name, remind, timeZone)
        const jpeg = db.prepare('SELECT jpeg FROM previews WHERE mission=?').get(row.id)?.jpeg
        sent = jpeg ? await send(row.telegram, text, row.id, jpeg) : await send(row.telegram, text, row.id)
      }
      if (remind) rememberAction(db, row.telegram, row.id, sent)
      else if (sent?.message_id > 0) {
        // A mission can be edited or completed while the initial send is in flight.
        db.prepare(
          `INSERT OR REPLACE INTO telegram_messages(mission,chat,message_id,photo,pending)
          SELECT m.id,u.telegram,?,?,CASE WHEN m.version=? THEN 0 ELSE m.version END
          FROM missions m JOIN users u ON u.id=m.assignee
          WHERE m.id=? AND m.assignee=? AND u.telegram=? AND (m.finished IS NULL OR m.status='done')`,
        ).run(sent.message_id, Number(!!sent.photo), row.version, row.id, row.recipient, row.telegram)
      }
      if (row.own)
        db.prepare(
          "UPDATE missions SET details=json_remove(details,'$.authorReminder') WHERE id=? AND json_extract(details,'$.authorReminder')=?",
        ).run(row.id, row.reminder)
      else
        db.prepare(
          'UPDATE missions SET announced=?, reminder=CASE WHEN reminder=? THEN NULL ELSE reminder END WHERE id=? AND assignee=?',
        ).run(now, remind ? row.reminder : null, row.id, row.recipient)
    } catch {
      console.warn('Telegram не доставил уведомление для миссии', row.id)
    }
  }
  await updateAnnouncements(db, send, timeZone)
  const stale = db
    .prepare(
      `
    SELECT t.* FROM telegram_actions t JOIN missions m ON m.id=t.mission
    JOIN users u ON u.telegram=t.chat
    WHERE m.finished IS NOT NULL OR (u.id<>m.assignee AND NOT coalesce(json_extract(m.details,'$.together'),0))`,
    )
    .all()
  for (const { chat, message_id, mission } of stale) {
    try {
      await send(chat, null, mission, null, { message_id, keyboardOnly: true, finish: false })
    } catch (error) {
      if (error.status !== 400 && error.status !== 403) continue
    }
    db.prepare('DELETE FROM telegram_actions WHERE chat=? AND message_id=?').run(chat, message_id)
  }
}
