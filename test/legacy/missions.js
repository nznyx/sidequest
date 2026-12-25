import { crc32 } from 'node:zlib'

import { check, place, string, categories } from '../../server/validation.ts'
import { indoorTarget, notifications } from './settings.js'
export { check, place } from '../../server/validation.ts'

function missionFields(db, author, body, now, bot, previous) {
  const { assignee, type, due = null, items = [] } = body
  const lead = bot ? (body.lead ?? null) : null
  check(
    [1, 2].includes(assignee) && db.prepare('SELECT id FROM users WHERE id=?').get(assignee),
    'Выберите исполнителя.',
  )
  check(categories.includes(type))
  const warmth = body.warmth ?? 2
  check(Number.isInteger(warmth) && warmth >= 1 && warmth <= 3, 'Выберите один из трёх уровней.')
  const inside = body.inside
    ? previous?.inside &&
      ['version', 'level', 'room', 'object'].every((k) => previous.inside[k] === body.inside[k])
      ? previous.inside
      : indoorTarget(db, body.inside)
    : null
  check(!inside || !body.place, 'Выберите комнату или точку на карте.')
  check(
    due === null ||
      (Number.isSafeInteger(due) && (due > now || due === previous?.due) && due < 8640000000000000),
    'Срок должен быть в будущем.',
  )
  check(lead === null || (due && [5, 10, 15, 30, 60, 120, 1440].includes(lead)))
  check(Array.isArray(items) && items.length <= 60, 'В списке может быть до 60 пунктов.')
  const together = body.together === true
  check(!together || author !== assignee, 'Выберите второго участника.')
  const retained = new Set()
  const details = {
    together,
    warmth,
    inside,
    type,
    title: string(body.title, 90),
    note: string(body.note ?? '', 800, false),
    place: body.place ? place(body.place) : null,
    due,
    lead,
    items: items.map((item) => {
      const name = string(item?.name, 120)
      const index = item.original
      const old = previous && Number.isInteger(index) && previous.items[index]
      const done = !!old && old.name === name && old.done && !retained.has(index)
      retained.add(index)
      return { name, optional: item.optional === true, done }
    }),
  }
  // For a short deadline, remind halfway through instead of sending two messages together.
  let reminder = null
  if (lead && due - now >= 120000) {
    const requested = due - lead * 60000
    reminder = requested > now ? requested : Math.round((due + now) / 2)
  }
  if (together) details.authorReminder = reminder
  return { details, reminder }
}

function announcedAt(db, author, assignee, now, bot) {
  return !bot || author === assignee || !notifications(db, assignee).missions ? now : null
}

export function createMission(db, author, body, now = Date.now(), bot = true) {
  const { details, reminder } = missionFields(db, author, body, now, bot)
  const { assignee } = body
  const photo = body.photo == null ? null : decodePhoto(body.photo)
  return transaction(db, () => {
    const id = db
      .prepare(
        `INSERT INTO missions(author, assignee, created, details, announced, reminder, status)
      VALUES (?,?,?,?,?,?,'taken')`,
      )
      .run(
        author,
        assignee,
        now,
        JSON.stringify(details),
        announcedAt(db, author, assignee, now, bot),
        reminder,
      ).lastInsertRowid
    if (body.documents != null) {
      check(Array.isArray(body.documents) && body.documents.length <= 3, 'Можно добавить до трёх документов.')
      for (const doc of body.documents) addDocument(db, id, doc)
    }
    if (bot && body.preview != null) {
      const jpeg = decodePreview(body.preview)
      db.prepare('INSERT INTO previews VALUES (?,?)').run(id, jpeg)
    }
    if (photo) db.prepare('INSERT INTO photos VALUES (?,?)').run(id, photo)
    return id
  })
}

export function editMission(db, user, body, now = Date.now(), bot = true) {
  const { id, version, assignee } = body
  check(Number.isSafeInteger(id) && Number.isSafeInteger(version))
  transaction(db, () => {
    const row = db.prepare('SELECT * FROM missions WHERE id=?').get(id)
    check(row, 'Миссия не найдена.', 404)
    check(db.prepare('SELECT 1 FROM users WHERE id=?').get(user), 'Войдите снова.', 401)
    const author = row.author
    check(!row.finished && row.version === version, 'Миссия изменилась. Откройте её заново.', 409)
    if (user !== author && row.assignee === author && assignee !== author)
      check(
        !db.prepare('SELECT 1 FROM photos WHERE mission=? UNION ALL SELECT 1 FROM documents WHERE mission=?').get(id, id),
        'У миссии есть личные вложения. Только автор может сменить исполнителя.',
        403,
      )
    const previous = JSON.parse(row.details)
    const { details, reminder } = missionFields(db, author, body, now, bot, previous)
    const sameSchedule = previous.due === details.due && previous.lead === details.lead
    if (sameSchedule && previous.together && details.together)
      details.authorReminder = previous.authorReminder
    const samePerson = row.assignee === assignee
    db.prepare(
      `UPDATE missions SET assignee=?,details=?,version=version+1,status='taken',
      announced=?,reminder=? WHERE id=?`,
    ).run(
      assignee,
      JSON.stringify(details),
      samePerson ? row.announced : announcedAt(db, author, assignee, now, bot),
      sameSchedule && samePerson ? row.reminder : reminder,
      id,
    )
    if (bot && samePerson && notifications(db, assignee).missions)
      db.prepare('UPDATE telegram_messages SET pending=? WHERE mission=?').run(version + 1, id)
    db.prepare('DELETE FROM previews WHERE mission=?').run(id)
    if (bot && body.preview != null)
      db.prepare('INSERT INTO previews VALUES (?,?)').run(id, decodePreview(body.preview))
  })
}

export function transaction(db, fn) {
  if (db.isTransaction) return fn()
  db.exec('BEGIN IMMEDIATE')
  try {
    const value = fn()
    db.exec('COMMIT')
    return value
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

function decodePhoto(encoded) {
  check(
    typeof encoded === 'string' && encoded.length <= 2_796_204,
    'Максимальный размер изображения 2 МБ.',
    413,
  )
  const png = Buffer.from(encoded, 'base64')
  const invalid = 'Загрузите изображение PNG.'
  check(
    png.length >= 57 &&
      png.length <= 2_097_152 &&
      png.toString('base64') === encoded &&
      png.subarray(0, 16).toString('hex') === '89504e470d0a1a0a0000000d49484452' &&
      [png.readUInt32BE(16), png.readUInt32BE(20)].every((n) => n > 0 && n <= 2048) &&
      png.subarray(-12).toString('hex') === '0000000049454e44ae426082',
    invalid,
  )
  let hasPixels = false
  for (let offset = 8; offset < png.length;) {
    check(offset + 12 <= png.length, invalid)
    const end = offset + 8 + png.readUInt32BE(offset)
    check(end <= png.length - 4 && crc32(png.subarray(offset + 4, end)) === png.readUInt32BE(end), invalid)
    const type = png.toString('latin1', offset + 4, offset + 8)
    if (type === 'IDAT' && end > offset + 8) hasPixels = true
    if (type === 'IEND') check(end === png.length - 4, invalid)
    offset = end + 4
  }
  check(hasPixels, invalid)
  return png
}

function editFiles(db, user, id, version) {
  const changed = db
    .prepare(
      'UPDATE missions SET version=version+1 WHERE id=? AND (author=? OR assignee=?) AND version=? AND finished IS NULL',
    )
    .run(id, user, user, version).changes
  check(changed, 'Вложение недоступно или миссия изменилась. Обновите список.', 409)
}

export function updatePhoto(db, user, { id, version, photo }) {
  check(Number.isSafeInteger(id) && Number.isSafeInteger(version))
  const png = photo === null ? null : decodePhoto(photo)
  transaction(db, () => {
    editFiles(db, user, id, version)
    if (png) db.prepare('INSERT OR REPLACE INTO photos VALUES (?,?)').run(id, png)
    else db.prepare('DELETE FROM photos WHERE mission=?').run(id)
  })
}

export function changeMission(db, user, { id, version, action, index }) {
  check(Number.isSafeInteger(id))
  const row = db.prepare('SELECT * FROM missions WHERE id=?').get(id)
  check(row, 'Миссия не найдена.', 404)
  check(row.version === version && !row.finished, 'Миссия изменилась. Проверьте её ещё раз.', 409)
  const details = JSON.parse(row.details)
  check(user === row.author || user === row.assignee, 'Это действие недоступно.', 403)
  check(
    action === 'cancel' ? user === row.author : user === row.assignee || details.together,
    'Это действие недоступно.',
    403,
  )
  let status = 'taken'
  if (action === 'toggle') {
    check(Number.isInteger(index) && details.items[index])
    details.items[index].done = !details.items[index].done
  } else if (action === 'finish') {
    check(
      details.items.every((i) => i.done || i.optional),
      'Отметьте обязательные пункты.',
    )
    status = 'done'
  } else if (action === 'cancel') {
    status = 'cancelled'
  } else {
    check(action === 'take' && row.status === 'new')
  }
  db.prepare('UPDATE missions SET details=?, status=?, finished=?, version=version+1 WHERE id=?').run(
    JSON.stringify(details),
    status,
    status === 'taken' ? null : Date.now(),
    id,
  )
}

export function listMissions(db) {
  return db
    .prepare(
      `SELECT id, author, assignee, CASE WHEN status='new' THEN 'taken' ELSE status END AS status, created, finished, version, reminder, details,
      (SELECT json_group_array(json_object('id', d.id, 'name', d.name, 'size', length(d.content))) FROM documents d WHERE d.mission=missions.id) AS documents,
      EXISTS(SELECT 1 FROM photos WHERE mission=missions.id) AS photo FROM missions
    ORDER BY finished IS NULL DESC, finished DESC, created DESC`,
    )
    .all()
    .map(({ details, documents, ...row }) => ({
      ...row,
      ...JSON.parse(details),
      documents: JSON.parse(documents),
    }))
}

export function frequent(missions, user) {
  const groups = new Map()
  for (const m of missions) {
    if (m.author !== user || m.status !== 'done') continue
    const key = JSON.stringify([
      m.type,
      !!m.together,
      m.title,
      m.note,
      m.inside,
      m.place?.name,
      m.place?.lat.toFixed(3),
      m.place?.lng.toFixed(3),
      m.items.map((i) => [i.name, i.optional]),
    ]).toLowerCase()
    if (!groups.has(key)) groups.set(key, { mission: m, count: 0 })
    groups.get(key).count++
  }
  return [...groups.values()]
    .filter((g) => g.count >= 2)
    .sort((a, b) => b.count - a.count)
    .slice(0, 4)
}

function addDocument(db, id, doc) {
  const name = string(doc?.name, 120)
  const ext = name.split('.').pop().toLowerCase()
  check(
    !/[\x00-\x1F\x7F\\/\u202a-\u202e\u2066-\u2069]/u.test(name) &&
      name.includes('.') &&
      ['pdf', 'txt', 'docx', 'xlsx'].includes(ext),
    'Поддерживаются PDF, TXT, DOCX и XLSX.',
  )
  check(typeof doc.data === 'string' && doc.data.length <= 5592408, 'Документ должен быть до 4 МБ.', 413)
  const data = Buffer.from(doc.data, 'base64')
  check(
    data.length > 0 && data.length <= 4194304 && data.toString('base64') === doc.data,
    'Пустой или повреждённый файл.',
  )
  const matches =
    ext === 'pdf'
      ? data.subarray(0, 5).toString() === '%PDF-'
      : ext === 'txt'
        ? !data.includes(0) && Buffer.from(data.toString('utf8')).equals(data)
        : data.subarray(0, 4).toString('hex') === '504b0304' &&
          data.includes(ext === 'docx' ? 'word/' : 'xl/')
  check(matches, 'Тип документа не соответствует расширению.')
  db.prepare('INSERT INTO documents(mission,name,content) VALUES (?,?,?)').run(id, name, data)
}
export function changeDocument(db, user, { id, version, add, remove }) {
  check(Number.isSafeInteger(id) && Number.isSafeInteger(version))
  transaction(db, () => {
    editFiles(db, user, id, version)
    if (add) {
      check(
        db.prepare('SELECT count(*) AS n FROM documents WHERE mission=?').get(id).n < 3,
        'Не более трёх документов.',
      )
      addDocument(db, id, add)
    } else {
      check(
        Number.isSafeInteger(remove) &&
          db.prepare('DELETE FROM documents WHERE mission=? AND id=?').run(id, remove).changes,
        'Документ не найден.',
        404,
      )
    }
  })
}
function decodePreview(encoded) {
  const message = 'Некорректный снимок карты.'
  check(typeof encoded === 'string' && encoded.length <= 1_400_000, message)
  const data = Buffer.from(encoded, 'base64')
  check(
    data.length >= 20 &&
      data.toString('base64') === encoded &&
      data.readUInt16BE(0) === 0xffd8 &&
      data.readUInt16BE(data.length - 2) === 0xffd9,
    message,
  )
  for (let i = 2; i + 10 < data.length && data[i] === 255;) {
    const type = data[i + 1],
      length = data.readUInt16BE(i + 2)
    if (type === 0xc0 || type === 0xc2) {
      check(length >= 8 && data.readUInt16BE(i + 5) === 720 && data.readUInt16BE(i + 7) === 720, message)
      return data
    }
    if (type === 0xda || length < 2) break
    i += 2 + length
  }
  check(false, message)
}
