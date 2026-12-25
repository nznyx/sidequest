import type { Action, State, Task } from './types.ts'
import {
  Heart,
  Trees,
  Dumbbell,
  Gift,
  Utensils,
  Cross,
  Coffee,
  ShoppingBag,
  Package,
  Star,
  Home,
  BriefcaseBusiness,
  X,
  MapPin,
} from 'lucide-react'

export const types: Record<
  string,
  {
    label: string
    title: string
    icon: typeof Heart
    lead: number
    together?: boolean
    list?: boolean
    ideas: Record<string, string>
    tip: string
  }
> = {
  date: {
    label: 'Свидание',
    title: 'Устроить свидание',
    lead: 60,
    icon: Heart,
    together: true,
    ideas: { 'В кино': 'Сходить в кино', 'Ужин вдвоём': 'Ужин вдвоём', Сюрприз: 'Свидание-сюрприз' },
    tip: 'Где встретимся и что надеть?',
  },
  walk: {
    label: 'Погулять',
    title: 'Погулять вместе',
    lead: 30,
    icon: Trees,
    together: true,
    ideas: {
      'В парк': 'Погулять в парке',
      'К воде': 'Прогуляться по набережной',
      'С собакой': 'Погулять с собакой',
    },
    tip: 'Точка встречи, маршрут, что взять',
  },
  food: {
    label: 'Поесть',
    title: 'Поесть вместе',
    lead: 30,
    icon: Utensils,
    together: true,
    ideas: {
      Завтрак: 'Позавтракать вместе',
      Обед: 'Встретиться на обед',
      Ужин: 'Ужин вдвоём',
      'С собой': 'Забрать еду с собой',
    },
    tip: 'Что закажем? На кого забронирован стол?',
  },
  coffee: {
    label: 'Кофе',
    title: 'Принести кофе',
    lead: 15,
    icon: Coffee,
    ideas: {
      Капучино: 'Принести капучино',
      Латте: 'Принести латте',
      Раф: 'Принести раф',
      'Флэт уайт': 'Принести флэт уайт',
    },
    tip: 'Капучино 300 мл на овсяном',
  },
  shopping: {
    label: 'Покупки',
    title: 'Купить продукты',
    lead: 60,
    icon: ShoppingBag,
    ideas: {
      'К ужину': 'Купить продукты к ужину',
      'На неделю': 'Закупиться на неделю',
      'Для дома': 'Купить всё для дома',
    },
    tip: 'Что взять на замену?',
    list: true,
  },
  pharmacy: {
    label: 'Аптека',
    title: 'Зайти в аптеку',
    lead: 30,
    icon: Cross,
    ideas: { 'Забрать заказ': 'Забрать заказ из аптеки', 'Пополнить аптечку': 'Пополнить аптечку' },
    tip: 'Название, дозировка и упаковка',
    list: true,
  },
  parcel: {
    label: 'ПВЗ',
    title: 'Забрать посылку',
    lead: 30,
    icon: Package,
    ideas: {
      Ozon: 'Забрать заказ из Ozon',
      Wildberries: 'Забрать заказ из Wildberries',
      СДЭК: 'Забрать посылку из СДЭК',
      Маркет: 'Забрать заказ из Маркета',
    },
    tip: 'Сколько посылок и что проверить?',
  },
  other: {
    label: 'Своё',
    title: '',
    lead: 30,
    icon: Star,
    ideas: { Встретить: 'Встретить после работы', Завезти: 'Завезти вещи', Помочь: 'Помочь по дому' },
    tip: 'Что важно учесть?',
  },
  workout: {
    label: 'Тренировка',
    title: 'Сходить на тренировку',
    lead: 30,
    icon: Dumbbell,
    together: true,
    ideas: { 'В зал': 'Потренироваться в зале', Пробежка: 'Выйти на пробежку', Бассейн: 'Сходить в бассейн' },
    tip: 'Упражнения, инвентарь, где встречаемся',
  },
  gift: {
    label: 'Подарки',
    title: 'Купить подарок',
    lead: 30,
    icon: Gift,
    ideas: { Выбрать: 'Выбрать подарок', Упаковать: 'Упаковать подарок', Вручить: 'Вручить подарок' },
    tip: 'Для кого, к какому поводу и на какую сумму?',
  },
}
export const slots = (data: State) => [
  { id: 'home', label: 'Дом', icon: Home },
  ...data.users.map((u) => ({
    id: 'work' + u.id,
    label: u.id === data.user ? 'Моя работа' : 'Работа · ' + u.name,
    icon: BriefcaseBusiness,
  })),
]
export function missionIcon(m: Task) {
  return m.inside && m.type === 'other' ? 'home' : m.type
}
export function TypeIcon({ type, size = 24 }: { type: string; size?: number }) {
  const Icon = types[type]?.icon || (type === 'home' ? Home : type === 'work' ? BriefcaseBusiness : MapPin)
  return <Icon size={size} strokeWidth={2.25} />
}
export function Art() {
  return <div className="art" aria-hidden="true" />
}
export function Close({ onClick, label = 'Закрыть' }: { onClick: Action; label?: string }) {
  return (
    <button aria-label={label} type="button" className="round" onClick={onClick}>
      <X size={21} />
    </button>
  )
}
export function momentText(ms: number | null | undefined) {
  if (!ms) return 'Без срока'
  const d = new Date(ms),
    now = new Date(),
    tomorrow = new Date()
  tomorrow.setDate(now.getDate() + 1)
  const day =
    d.toDateString() === now.toDateString()
      ? 'Сегодня'
      : d.toDateString() === tomorrow.toDateString()
        ? 'Завтра'
        : d.toLocaleDateString('ru', { day: 'numeric', month: 'short' })
  return day + ', ' + d.toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' })
}

export async function api<T = State>(path: string, body?: object): Promise<T> {
  const r = await fetch('/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'X-Sidequest': '1', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  }).catch(() => {
    throw Error('Нет связи с сервером. Проверьте подключение.')
  })
  const data = await r.json().catch(() => {
    throw Error('Сервер временно недоступен. Попробуйте ещё раз.')
  })
  if (!r.ok) throw Object.assign(Error(data.error), { status: r.status })
  return data
}

// The existing cover sheet has two columns and four rows.
export const coverIndex = (type: string) =>
  ['date', 'walk', 'food', 'coffee', 'shopping', 'pharmacy', 'parcel', 'other'].indexOf(type)
export function HeartMark({ value = 2, size = 24 }) {
  const width = value === 1 ? 35 : 46
  const plus = (x: number, y: number) => <path d={`M${x - 3.5} ${y}h7M${x} ${y - 3.5}v7`} />
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={(size * width) / 24}
      height={size}
      viewBox={`0 0 ${width} 24`}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeWidth="2.4"
      aria-hidden="true"
    >
      {plus(5, value === 3 ? 17 : 12)}
      {value > 1 && plus(16, value === 3 ? 17 : 12)}
      {value === 3 && plus(10.5, 7)}
      <Heart fill="currentColor" x={width - 24} y={0} size={24} strokeWidth={2.25} />
    </svg>
  )
}

export function Warmth({
  value = 2,
  onChange,
  size = 22,
}: {
  value?: number
  size?: number
  onChange?: (n: number) => void
}) {
  const label = 'Сердечность ' + value + ' из 3'
  if (!onChange)
    return (
      <span className="warmth" role="img" aria-label={label}>
        <HeartMark value={value} size={size} />
      </span>
    )
  return (
    <div className="warmthScale">
      {[1, 2, 3].map((level) => (
        <span className={level === value ? 'active' : ''} key={level}>
          <HeartMark value={level} size={25} />
        </span>
      ))}
      <input
        type="range"
        min="1"
        max="3"
        step="1"
        aria-label="Сердечность"
        value={value}
        aria-valuetext={value + ' из 3'}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  )
}
