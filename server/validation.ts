import type { Place } from '../src/types.ts'
export function check(
  condition: unknown,
  message = 'Проверьте данные миссии.',
  status = 400,
): asserts condition {
  if (!condition) throw Object.assign(new Error(message), { status })
}

export function string(value: unknown, length: number, required = true) {
  check(typeof value === 'string' && value.trim().length <= length && (!required || value.trim()))
  return value.trim()
}

export function place(value: Place) {
  check(value, 'Выберите точку на карте.')
  const { lat, lng, name } = value
  check(
    Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 85.05113 && Math.abs(lng) <= 180,
    'Выберите точку на карте.',
  )
  return { name: string(name, 180), lat, lng, ...(value.address && { address: string(value.address, 300) }) }
}

export const categories = [
  'coffee',
  'shopping',
  'parcel',
  'other',
  'date',
  'walk',
  'food',
  'pharmacy',
  'workout',
  'gift',
]

export const placeColors: Record<string, [string, string]> = {
  blue: ['Синий', '#2256e4'],
  violet: ['Фиолетовый', '#7746ce'],
  pink: ['Розовый', '#ad269e'],
  red: ['Красный', '#cf3652'],
  orange: ['Оранжевый', '#c25812'],
  green: ['Зелёный', '#148355'],
  teal: ['Бирюзовый', '#007a8b'],
}
