import type { Selection, Box, NamedBox, Furniture, Opening, Room, Plan } from '../src/types.ts'
import { check, place } from './validation.ts'
import {
  cutsOnWall,
  fitsRoom,
  footprint,
  length,
  openings,
  outline,
  roomsOverlap,
  simpleRing,
} from './geometry.ts'

// All dimensions are in metres. Objects use coordinates relative to their room.
export const furniture: Record<string, [string, number, number, number, string?]> = {
  sink: ['Раковина', 0.8, 0.6, 0.88, 'Помыть посуду'],
  stove: ['Плита', 0.6, 0.6, 0.9],
  table: ['Стол', 1.5, 0.85, 0.75],
  chair: ['Стул', 0.5, 0.5, 0.48],
  fridge: ['Холодильник', 0.7, 0.65, 1.85],
  stairs: ['Лестница', 1, 2.4, 2.4],
  bed: ['Кровать', 1.65, 2.1, 0.55],
  sofa: ['Диван', 2.2, 0.95, 0.75],
  cabinet: ['Шкаф', 1.8, 0.6, 2],
  washer: ['Стиральная машина', 0.65, 0.6, 0.9, 'Запустить стирку'],
  bath: ['Ванна', 0.8, 1.65, 0.65],
  plant: ['Растение', 0.45, 0.45, 0.55],
  printer3d: ['3D-принтер', 0.46, 0.5, 0.58, 'Снять деталь с 3D-принтера'],
  microwave: ['Микроволновка', 0.48, 0.36, 0.29],
  kettle: ['Чайник', 0.24, 0.22, 0.25],
  coffeeMachine: ['Кофемашина', 0.27, 0.34, 0.32, 'Приготовить кофе'],
  counter: ['Столешница', 1.2, 0.6, 0.88],
  toilet: ['Унитаз', 0.4, 0.7, 0.65],
  bin: ['Мусорное ведро', 0.28, 0.28, 0.42, 'Вынести мусор'],
  desk: ['Рабочий стол', 1.4, 0.7, 0.75],
  computer: ['Компьютер', 0.7, 0.5, 0.45, 'Обновить систему'],
  laptop: ['Ноутбук', 0.36, 0.26, 0.24, 'Зарядить ноутбук'],
  tv: ['Телевизор', 1.2, 0.22, 0.75, 'Посмотреть фильм вместе'],
  dresser: ['Комод', 1, 0.48, 0.72],
  vanity: ['Туалетный столик', 1, 0.45, 1.16],
  stool: ['Табурет', 0.4, 0.4, 0.44],
  shelf: ['Стеллаж', 1.1, 0.35, 1.2],
  coffeeTable: ['Журнальный столик', 0.6, 0.6, 0.42],
  rug: ['Ковёр', 1.5, 2, 0.025],
  lamp: ['Торшер', 0.31, 0.31, 1.35],
  vacuum: ['Пылесос', 0.28, 0.26, 1, 'Пропылесосить квартиру'],
  rail: ['Вешалка', 1.2, 0.45, 1.35],
  dryer: ['Сушилка', 1.65, 0.58, 0.9, 'Снять бельё с сушилки'],
  hamper: ['Корзина для белья', 0.48, 0.36, 0.54],
  boxes: ['Коробки', 0.75, 0.45, 0.6],
  tree: ['Ёлка', 0.85, 0.85, 1.45],
  radiator: ['Батарея', 1, 0.14, 0.62],
  other: ['Предмет', 0.8, 0.8, 0.65],
}
// A mission can be attached to a room or to an object with a specific action.
export const actionFor = (object?: Furniture | null) => object && furniture[object.type][4]

function between(value: number, min: number, max: number, label: string) {
  check(Number.isFinite(value) && value >= min && value <= max, label + ' от ' + min + ' до ' + max + '.')
  return value
}
function list<T>(value: T[], limit: number, label: string, min = 0) {
  check(
    Array.isArray(value) && value.length >= min && value.length <= limit,
    label + ' от ' + min + ' до ' + limit + '.',
  )
  return value
}
function box(item: NamedBox, ids: Set<string>) {
  check(
    typeof item?.id === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(item.id) && !ids.has(item.id),
    'У каждой комнаты и предмета должен быть уникальный id.',
  )
  ids.add(item.id)
  check(
    typeof item.name === 'string' && item.name.trim() && item.name.length <= 40,
    'Укажите название до 40 символов.',
  )
  return {
    id: item.id,
    name: item.name.trim(),
    x: between(item.x, 0, 100, 'Координата X'),
    y: between(item.y, 0, 100, 'Координата Y'),
    w: between(item.w, 0.1, 100, 'Ширина'),
    h: between(item.h, 0.1, 100, 'Глубина'),
  }
}
function walls(room: NamedBox & { openings?: Opening[] }, item: Room) {
  if (item.outline !== undefined) {
    const ring = list(item.outline, 48, 'Вершин в контуре', 3).map((p) => {
      list(p, 2, 'Координат вершины', 2)
      return [between(p[0], 0, room.w, 'Вершина X'), between(p[1], 0, room.h, 'Вершина Y')]
    })
    for (const [i, size] of [room.w, room.h].entries()) {
      const values = ring.map((p) => p[i])
      check(
        Math.min(...values) === 0 && Math.max(...values) === size,
        'Контур «' + room.name + '» должен совпадать с габаритами комнаты.',
      )
    }
    check(simpleRing(ring), 'Проверьте контур «' + room.name + '». Стены не могут пересекаться.')
    room.outline = ring
  }
  if (item.openings !== undefined) {
    const ring = outline(room)
    room.openings = list(item.openings, 32, 'Проёмов').map((hole) => {
      const { type, edge, offset, width } = hole || {}
      check(['door', 'window', 'passage', 'railing'].includes(type), 'Неизвестный тип проёма.')
      check(Number.isInteger(edge) && edge >= 0 && edge < ring.length, 'Укажите стену для проёма.')
      const size = length(ring[edge], ring[(edge + 1) % ring.length])
      between(offset, 0, size, 'Отступ проёма, м')
      between(width, 0.1, size + 1e-6, 'Ширина проёма, м')
      check(offset + width <= size + 1e-6, 'Проём выходит за стену в комнате «' + room.name + '».')
      // Older plans stored a hinged door at the same opening.
      return { type: type === 'door' ? 'passage' : type, edge, offset, width }
    })
  }
}

export function normalizePlan(value: Plan): Plan {
  check(value?.schema === 1, 'Нужна планировка формата Sidequest с полем schema = 1.')
  const floorHeight = between(value.floorHeight, 2, 6, 'Высота этажа, м')
  const levels = new Set<number>()
  const floors = list(value.floors, 10, 'Этажей', 1).map((floor) => {
    const level = between(floor?.level, 1, 160, 'Этаж')
    check(Number.isInteger(level) && !levels.has(level), 'Укажите разные целые номера этажей.')
    levels.add(level)
    const ids = new Set<string>()
    const rooms = list(floor.rooms, 32, 'Комнат на этаже', 1).map((item) => {
      const room = box(item, ids)
      check(
        room.w >= 0.5 && room.h >= 0.5 && room.x + room.w <= 100 && room.y + room.h <= 100,
        'План должен помещаться на поле 100 × 100 м. Стороны комнаты от 0,5 м.',
      )
      // Preserve the original palette index when importing and exporting older plans.
      check(Number.isInteger(item.color) && item.color >= 0 && item.color <= 8, 'Неизвестный цвет комнаты.')
      walls(room, item)
      const objects = list(item.objects, 48, 'Предметов в комнате').map((obj) => {
        const object: Omit<Furniture, 'type'> = box(obj, ids)
        check(typeof obj.type === 'string' && Object.hasOwn(furniture, obj.type), 'Неизвестный тип предмета.')
        check(fitsRoom(room, object), '«' + object.name + '» выходит за границы комнаты «' + room.name + '».')
        if (obj.finish !== undefined) {
          check(
            typeof obj.finish === 'string' && /^#[a-fA-F0-9]{6}$/.test(obj.finish),
            'Проверьте цвет предмета.',
          )
          object.finish = obj.finish
        }
        if (obj.rotation !== undefined) {
          check([0, 90, 180, 270].includes(obj.rotation), 'Поворот предмета должен быть кратен 90°.')
          object.rotation = obj.rotation
        }
        if (obj.z !== undefined) object.z = between(obj.z, 0, floorHeight - 0.3, 'Высота над полом, м')
        return { ...object, type: obj.type }
      })
      return { ...room, color: item.color, objects }
    })
    const holes = openings(rooms)
    for (let i = 0; i < rooms.length; i++) {
      const a = rooms[i]
      for (const b of rooms.slice(i + 1)) {
        check(!roomsOverlap(a, b), 'Комнаты «' + a.name + '» и «' + b.name + '» пересекаются.')
      }
      const ring = footprint(a)
      ring.forEach((start, j) => {
        const cuts = cutsOnWall(start, ring[(j + 1) % ring.length], holes)
        check(
          cuts.every(([x], k) => !k || x >= cuts[k - 1][1] - 1e-6),
          'Проёмы на стене «' + a.name + '» пересекаются. Общий проём укажите один раз.',
        )
      })
    }
    return { level, rooms }
  })
  const plan = {
    schema: 1,
    east: between(value.east, -100, 100, 'Смещение на восток, м'),
    north: between(value.north, -100, 100, 'Смещение на север, м'),
    angle: between(value.angle, -360, 360, 'Угол, °'),
    floorHeight,
    ...(value.home !== undefined && { home: place(value.home) }),
    floors,
  }
  check(JSON.stringify(plan).length <= 120000, 'Слишком большой план. Уменьшите число объектов.')
  return plan
}
export function roomTarget(plan?: Plan | null, inside?: Selection | null) {
  const floor = plan?.floors.find((f) => f.level === inside?.level)
  const room = floor?.rooms.find((r) => r.id === inside?.room)
  const object = room?.objects.find((o) => o.id === inside?.object)
  return { floor, room, object }
}
export function dimensions(rooms: Box[]) {
  return {
    width: Math.max(...rooms.map((r) => r.x + r.w), 1),
    height: Math.max(...rooms.map((r) => r.y + r.h), 1),
  }
}
