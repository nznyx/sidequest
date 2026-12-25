import example from '../../server/example.json' with { type: 'json' }
import { saveLayout } from './settings.js'
import { createMission } from './missions.js'

export function seed(db) {
  db.exec(`INSERT INTO users (login, name, password) VALUES ('max', 'Макс', ''), ('anya', 'Аня', '')`)
  const save = db.prepare('INSERT INTO places VALUES(?, ?)')
  save.run('home', JSON.stringify({ name: 'Дом', lng: 30.31732, lat: 59.92962 }))
  save.run('work1', JSON.stringify({ name: 'Работа', lng: 30.3322, lat: 59.93605 }))
  saveLayout(db, { version: 0, plan: example })
  const now = Math.floor(Date.now() / 300000) * 300000
  const coffee = {
    type: 'coffee',
    warmth: 2,
    title: 'Кофе для Ани',
    note: 'Большой капучино на овсяном молоке, без сахара.',
    place: { name: 'Цех85', lng: 30.3263141, lat: 59.9340778 },
    assignee: 1,
    lead: 15,
    due: now + 45 * 60000,
  }
  createMission(db, 2, coffee)
  createMission(db, 2, {
    type: 'date',
    warmth: 3,
    title: 'Прогулка вдвоём',
    assignee: 1,
    together: true,
    place: { name: 'Банковский мост', lng: 30.3249311, lat: 59.9321789 },
    note: 'Встретимся у грифонов, прогуляемся вдоль канала и зайдём на десерт.',
    due: now + 120 * 60000,
    lead: 30,
  })
  const id = createMission(db, 2, {
    type: 'shopping',
    title: 'Купить продукты',
    assignee: 1,
    lead: 60,
    place: { name: 'Перекрёсток', lng: 30.3158586, lat: 59.935793 },
    due: now + 180 * 60000,
    items: [
      { name: 'Яйца, 10 шт.' },
      { name: 'Молоко 3,2%' },
      { name: 'Хлеб' },
      { name: 'Клубника', optional: true },
    ],
  })
  db.prepare(
    "UPDATE missions SET status='taken', details=json_set(details,'$.items[0].done',json('true')) WHERE id=?",
  ).run(id)
  createMission(db, 1, {
    type: 'parcel',
    warmth: 1,
    title: 'Забрать посылку',
    assignee: 2,
    place: { name: 'СДЭК', lng: 30.3273457, lat: 59.9276543 },
    due: now + 1440 * 60000,
    lead: 30,
  })
  createMission(db, 2, {
    type: 'other',
    title: 'Полить цветы',
    assignee: 1,
    inside: { version: 1, level: 3, room: 'living' },
    note: 'Пальме у окна хватит одного стакана.',
    warmth: 3,
    due: now + 240 * 60000,
    lead: 30,
  })
  for (const author of [1, 2]) {
    for (const days of [1, 4]) {
      const t = now - days * 86400000
      const past = createMission(
        db,
        author,
        {
          ...coffee,
          due: t + 3600000,
          assignee: 3 - author,
          ...(author === 1 && { title: 'Латте с карамелью', note: 'Средний, с собой' }),
        },
        t,
      )
      db.prepare("UPDATE missions SET status='done', finished=? WHERE id=?").run(t + 1800000, past)
    }
  }
}
