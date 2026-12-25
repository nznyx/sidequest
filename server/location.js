import { observe } from './monitoring.js'

// The model can describe a search, but only Photon can supply its coordinates.
const lower = (s) => s.trim().toLowerCase().replaceAll('ё', 'е')
const clean = (s) => lower(s).replace(/[^\p{L}\p{N}]/gu, '')
function sameStreet(requested, actual) {
  const split = (s) => {
    const value = lower(s)
      .replace(/пр-(?:к)?т|пр\.(?=\s|$)/u, 'проспект')
      .replace(/(?:^|\s)ул\.(?=\s|$)/u, ' улица')
    const kind = value.match(/(?:^|\s)(проспект|улица)(?=\s|$)/u)?.[1]
    return { kind, key: clean(kind ? value.replace(kind, '') : value) }
  }
  const a = split(requested),
    b = split(actual)
  return a.key === b.key && (!a.kind || !b.kind || a.kind === b.kind)
}
const houseKey = (s) =>
  lower(s)
    .replace(/^д(?:ом)?\.?\s*(?=\d)/u, '')
    .replace(/литера|лит\.?/gu, '')
    .replace(/корпус|корп\.?/g, 'к')
    .replace(/[.\s]/g, '')
const brand = (s) =>
  s
    .replace(/^(?:сд[еэ]к[аеу]?|cdek)$/iu, 'СДЭК')
    .replace(/^озон[аеу]?$/iu, 'Ozon')
    .replace(/^(?:вб|wb|вайлдберри[зс])$/iu, 'Wildberries')
const tokens = (s) => lower(s).match(/\p{L}+|\d+/gu) || []

// Only send short place fields grounded in the user's own words. In particular,
// never use the title, notes, shipment numbers or a whole chat message as q.
function queryFor(search, turns) {
  const values = [
    search?.street && search?.house ? '' : search?.name,
    search?.street,
    typeof search?.house === 'number' ? String(search.house) : search?.house,
    search?.city,
  ].map((v) => v ?? '')
  if (!values.every((v) => typeof v === 'string' && v.length <= 80)) return
  const [raw, street, number, city] = values.map((v) => v.trim())
  const name = brand(raw)
  const house = houseKey(number).replace(/(\d)к$/, '$1')
  if (
    (!name && !street) ||
    (house && (!street || !/^\d{1,4}(?:\/\d{1,4})?(?:[кс]\d{1,3})?[а-я]?$/u.test(house)))
  )
    return
  const words = turns.filter((t) => t.role === 'user').flatMap((t) => tokens(t.content))
  for (const field of [name, street, city]) {
    if (!field) continue
    const parts = tokens(field)
    if (
      !/\p{L}/u.test(field) ||
      field.replace(/\D/g, '').length > 4 ||
      !/^[\p{L}\d .«»"'-]+$/u.test(field) ||
      !parts.length ||
      parts.length > 6 ||
      /паспорт|парол|телефон|заказ|трек|отправлен|посылк|код|номер|секрет|пин/iu.test(field)
    )
      return
    for (const word of parts) {
      if (field === street && ['проспект', 'улица', 'пр', 'кт', 'т', 'ул'].includes(word)) continue
      // Allow Russian case endings, e.g. Новочеркасском / Новочеркасский.
      const stem = word.length > 5 ? word.slice(0, -2) : word
      if (
        !words.some(
          (w) =>
            lower(brand(w)) === word ||
            (stem.length >= 3 && w.startsWith(stem) && w.length <= stem.length + 3),
        )
      )
        return
    }
  }
  if (
    house &&
    !tokens(house)
      .filter((w) => /^\d/.test(w))
      .every((n) => words.includes(n))
  )
    return
  // Photon indexes "33 к3" as two tokens. Petersburg addresses often omit the cadastral letter А.
  const formatted = house.replace(/(\/\d+)а$/u, '$1').replace(/([кс]\d)/u, ' $1')
  return { name, street, house, city, q: [name, street, formatted, city].filter(Boolean).join(' ') }
}

async function lookup(query, center, signal) {
  const params = new URLSearchParams({ q: query.q, lang: 'default', limit: 12 })
  if (center) {
    params.set('lat', center.lat.toFixed(1))
    params.set('lon', center.lng.toFixed(1))
  }
  const response = await fetch('https://photon.komoot.io/api/?' + params, { signal, redirect: 'error' })
  if (!response.ok) throw Error('Поиск недоступен')
  const { features } = await response.json()
  const results = new Map()
  for (const { properties: p, geometry } of features) {
    if (geometry?.type !== 'Point' || !p) continue
    const [lng, lat] = geometry.coordinates
    if (!Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lat) > 85 || Math.abs(lng) > 180) continue
    const { name = '', street = '', housenumber = '', city = '' } = p
    if (query.city && clean(city) !== clean(query.city)) continue
    if (query.name && clean(query.name) !== clean(brand(name))) continue
    if (query.street && !sameStreet(query.street, street)) continue
    const house = houseKey(housenumber)
    if (query.house && house.match(/^\d+/)?.[0] !== query.house.match(/^\d+/)[0]) continue
    const address = [[street, housenumber].filter(Boolean).join(' '), city].filter(Boolean).join(', ')
    if (!address && !name) continue
    const label = query.house ? address : name || address
    if (label.length > 180 || address.length > 300 || /[\r\n]/.test(label + address)) continue
    const building = p.osm_key === 'building' || p.osm_key === 'place'
    const place = { name: label, address, lat, lng }
    const nearby =
      center && Math.hypot((lng - center.lng) * Math.cos((lat * Math.PI) / 180), lat - center.lat) < 0.4
    const exact = !!(query.street && query.house && query.house === house && (query.city || nearby))
    const omittedLetter =
      (nearby || query.city) &&
      city === 'Санкт-Петербург' &&
      building &&
      /\/\d+а$/u.test(query.house) &&
      query.house === house + 'а'
    results.set(lng + ',' + lat, { place, exact, building, omittedLetter })
  }
  const all = [...results.values()]
  if (!query.house) return all
  // Ignore shops and ATMs inside a building when the address itself has a pin.
  const buildings = all.filter((r) => r.building)
  if (buildings.some((r) => r.exact)) return buildings
  if (!all.some((r) => r.exact) && buildings.length === 1 && buildings[0].omittedLetter)
    return [{ ...buildings[0], exact: true }]
  return all
}

export function selection(pending, text) {
  if (!pending) return
  const reply = lower(text).replace(/[.!]+$/, '')
  if (reply === 'без места') return null
  if (reply === 'да' && pending.options.length === 1) return pending.options[0]
  if (pending.options.length && /^\d$/.test(reply)) return pending.options[Number(reply) - 1] ?? false
}

// Pending options stay in the local dialog, never in the provider's messages.
// A batch is committed only when every requested location has been resolved.
export async function resolveLocations(plan, turns, center, locations = {}) {
  if (plan?.question || !Array.isArray(plan?.missions) || plan.missions.length > 3) return {}
  const signal = AbortSignal.timeout(7000)
  for (const [index, m] of plan.missions.entries()) {
    if (!m?.search || Object.hasOwn(locations, index)) continue
    const query = queryFor(m.search, turns)
    let results = []
    let reason = 'Уточните название места и адрес.'
    if (query) {
      try {
        results = await observe('photon.search', () => lookup(query, center, signal))
        reason = 'Точного совпадения нет. Уточните адрес.'
      } catch {
        reason = 'Поиск мест временно недоступен. Повторите адрес позже.'
      }
    }
    const exact = results.filter((r) => r.exact)
    if (exact.length === 1 && (results.length === 1 || /\D/.test(query.house))) {
      locations[index] = exact[0].place
      continue
    }
    const options = (exact.length > 1 ? exact : results).slice(0, 3).map((r) => r.place)
    const labels = options.map((p) =>
      [p.name, p.address !== p.name && p.address].filter(Boolean).join(', ').slice(0, 120),
    )
    if (options.length === 1) reason = 'Подойдёт ' + labels[0] + '? Ответьте «да» или уточните адрес.'
    if (options.length > 1)
      reason = 'Выберите номер или уточните адрес.\n' + labels.map((s, i) => i + 1 + '. ' + s).join('\n')
    return {
      question: reason + '\nМожно ответить «без места».',
      pending: { plan, index, options, locations },
    }
  }
  return { locations }
}
