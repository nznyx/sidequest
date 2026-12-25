import { categories, placeColors, check, place, string } from '../../server/validation.ts'
import { normalizePlan, roomTarget } from '../../server/plan.ts'

export function notifications(db, user) {
  const row = db.prepare('SELECT missions,reminders FROM notification_settings WHERE user=?').get(user)
  return { missions: row?.missions !== 0, reminders: row?.reminders !== 0 }
}

export function saveNotifications(db, user, { missions, reminders }, now) {
  check(typeof missions === 'boolean' && typeof reminders === 'boolean')
  const old = notifications(db, user)
  if (!missions)
    db.prepare(
      'UPDATE missions SET announced=? WHERE assignee=? AND finished IS NULL AND announced IS NULL',
    ).run(now, user)
  if (!old.reminders || !reminders) {
    db.prepare('UPDATE missions SET reminder=NULL WHERE assignee=? AND finished IS NULL AND reminder<=?').run(
      user,
      now,
    )
    db.prepare(
      "UPDATE missions SET details=json_remove(details,'$.authorReminder') WHERE author=? AND finished IS NULL AND json_extract(details,'$.authorReminder')<=?",
    ).run(user, now)
  }
  db.prepare('INSERT OR REPLACE INTO notification_settings(user,missions,reminders) VALUES (?,?,?)').run(
    user,
    Number(missions),
    Number(reminders),
  )
}

const defaults = {
  names: [
    'ВкусВилл',
    'Цех 85',
    'Ozon',
    'Wildberries',
    'СДЭК',
    'Магнит',
    'Пятёрочка',
    'Мама Рома',
    'Гипер Лента',
    'Супер Лента',
    'Яндекс Маркет',
    'Булочные Ф. Вольчека',
    'Спортивные площадки',
    'Elite Gym',
    'Цветы опт розница',
    'Дикси',
    'Фикс Прайс',
    'Британские пекарни',
    'Буше',
    'Вкусно и точка',
    'Ростикс',
    'Теремок',
    'Бургер Кинг',
  ],
  points: [
    {
      id: 'ozon-34',
      name: 'Ozon',
      address: 'Новочеркасский проспект, 34',
      lng: 30.4141957,
      lat: 59.92704,
      preset: 'parcel',
    },
    {
      id: 'wb-47',
      name: 'Wildberries',
      address: 'Новочеркасский проспект, 47 к1',
      lng: 30.4133256,
      lat: 59.9267308,
      preset: 'parcel',
    },
  ],
}
export function favorites(db, user) {
  function read(owner) {
    const row = db.prepare('SELECT * FROM favorites WHERE owner=?').get(owner)
    return row
      ? { version: row.version, ...JSON.parse(row.favorites) }
      : { version: 0, ...(owner ? { names: [], points: [] } : defaults) }
  }
  return { family: read(0), personal: read(user) }
}
export function saveFavorites(db, user, { scope, version, names, points, greenSpaces }) {
  check(['family', 'personal'].includes(scope) && Number.isSafeInteger(version))
  const owner = scope === 'personal' ? user : 0
  check(
    Array.isArray(names) && names.length <= 100 && Array.isArray(points) && points.length <= 150,
    'Можно сохранить до 100 названий и 150 точек в одном списке.',
  )
  check(greenSpaces === undefined || typeof greenSpaces === 'boolean')
  const ids = new Set()
  const data = {
    ...(owner && greenSpaces !== undefined && { greenSpaces }),
    names: [...new Set(names.map((s) => string(s, 70)))],
    points: points.map((p) => {
      const { id, preset, color } = p || {}
      check(
        typeof id === 'string' &&
          /^[a-zA-Z0-9_-]{1,60}$/.test(id) &&
          !ids.has(id) &&
          categories.includes(preset),
      )
      ids.add(id)
      check(color === undefined || (typeof color === 'string' && Object.hasOwn(placeColors, color)))
      return { ...place(p), id, preset, color }
    }),
  }
  const json = JSON.stringify(data)
  const result =
    version === 0
      ? db.prepare('INSERT OR IGNORE INTO favorites VALUES (?,1,?)').run(owner, json)
      : db
          .prepare('UPDATE favorites SET favorites=?,version=version+1 WHERE owner=? AND version=?')
          .run(json, owner, version)
  check(result.changes, 'Список изменился. Откройте его заново.', 409)
}

export function layout(db, version) {
  const row =
    version == null
      ? db.prepare('SELECT * FROM layouts ORDER BY version DESC LIMIT 1').get()
      : db.prepare('SELECT * FROM layouts WHERE version=?').get(version)
  return row ? { version: row.version, plan: JSON.parse(row.plan) } : { version: 0, plan: null }
}
export function saveLayout(db, { version, plan, previousHome }) {
  const { home, ...normalized } = normalizePlan(plan)
  const current = db.prepare("SELECT place FROM places WHERE slot='home'").get()
  check(home || current, 'Сначала отметьте дом на карте или загрузите план с координатами.')
  check(layout(db).version === version, 'План изменился. Откройте редактор снова.', 409)
  if (previousHome !== undefined) {
    const expected = previousHome && place(previousHome)
    const actual = current ? place(JSON.parse(current.place)) : null
    check(
      JSON.stringify(actual) === JSON.stringify(expected),
      'Отметка дома изменилась. Откройте редактор снова.',
      409,
    )
  }
  if (home) db.prepare("INSERT OR REPLACE INTO places VALUES('home',?)").run(JSON.stringify(home))
  db.prepare('INSERT INTO layouts VALUES(?,?)').run(version + 1, JSON.stringify(normalized))
  // Retain old floor plans only while an existing mission references them.
  db.prepare(
    "DELETE FROM layouts WHERE version<>? AND version NOT IN (SELECT json_extract(details,'$.inside.version') FROM missions WHERE json_extract(details,'$.inside.version') IS NOT NULL AND status<>'cancelled')",
  ).run(version + 1)
}
export function indoorTarget(db, target) {
  const { plan, version } = layout(db)
  check(
    plan && version === target.version && db.prepare("SELECT 1 FROM places WHERE slot='home'").get(),
    'План дома изменился. Выберите комнату заново.',
    409,
  )
  const { floor, room, object } = roomTarget(plan, target)
  check(room && (target.object == null || object), 'Комната или предмет не найдены.')
  return {
    version,
    level: floor.level,
    room: room.id,
    object: object?.id ?? null,
    label: [room.name, object?.name].filter(Boolean).join(' · '),
  }
}
