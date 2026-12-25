// Variables used by Scriptable.
// icon-color: pink; icon-glyph: heart;
const defaultServer = ''
const key = 'sidequest.widget.v1'
const pink = '#FF77AB'
const muted = '#BFC2D8'
const categories = {
  date: ['heart.fill', '#FF699C'],
  walk: ['leaf.fill', '#ADE373'],
  food: ['fork.knife', '#FFD67D'],
  coffee: ['cup.and.saucer.fill', '#FF7DB2'],
  shopping: ['bag.fill', '#50E2C7'],
  pharmacy: ['cross.fill', '#70DBFF'],
  parcel: ['shippingbox.fill', '#FFAF63'],
  workout: ['dumbbell.fill', '#94CAFF'],
  gift: ['gift.fill', '#FF8E99'],
  other: ['star.fill', '#BB94FF'],
}

function origin(text) {
  const match = /^https:\/\/([a-z0-9.-]+)(?::(\d{1,5}))?\/?$/i.exec(text.trim())
  if (!match || (match[2] && (+match[2] < 1 || +match[2] > 65535))) return null
  return text.trim().replace(/\/$/, '')
}

async function request(server, path, cookie, body) {
  const req = new Request(server + '/api/' + path)
  req.timeoutInterval = 10
  req.onRedirect = () => null
  const headers = { 'X-Sidequest': '1' }
  if (cookie) headers.Cookie = cookie
  if (body) {
    req.method = 'POST'
    headers['Content-Type'] = 'application/json'
    req.body = JSON.stringify(body)
  }
  req.headers = headers
  const text = await req.loadString()
  const response = req.response
  if (response.statusCode === 401) return null
  if (response.statusCode !== 200) throw Error('Нет ответа от Sidequest')
  const board = JSON.parse(text)
  if (board === null) return null
  if (!board.user || !Array.isArray(board.missions)) throw Error('Нет данных')
  if (path === 'login') {
    const session = (response.cookies || []).find(c => c.name === '__Host-sidequest' || c.name === 'sidequest')
    if (!session || !session.value) throw Error('Нет сессии')
    cookie = session.name + '=' + session.value
  }
  // Keep only the rows visible on the largest widget. Do not cache the full board.
  const mine = board.missions.filter(m => m.status === 'taken' && (m.assignee === board.user || m.together))
  mine.sort((a, b) => (a.due || Infinity) - (b.due || Infinity))
  const rows = mine.slice(0, 6).map(m => ({
    id: m.id, title: m.title, type: m.type, due: m.due,
    place: m.together ? 'Вместе' : m.inside?.label || m.place?.name || '',
  }))
  return { server, cookie, rows, count: mine.length, zone: board.timeZone, updated: Date.now() }
}

function deadline(due, zone, now) {
  if (!due) return 'Без срока'
  const format = new Intl.DateTimeFormat('ru-RU', {
    timeZone: zone, day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  })
  function parts(ms) {
    const p = {}
    for (const part of format.formatToParts(new Date(ms))) p[part.type] = part.value
    p.date = Date.UTC(+p.year, +p.month - 1, +p.day)
    return p
  }
  const d = parts(due)
  const days = (d.date - parts(now).date) / 86400000
  const label = days === 0 ? 'Сегодня' : days === 1 ? 'Завтра' : d.day + '.' + d.month
  return label + ' ' + d.hour + ':' + d.minute
}

function text(parent, title, size, color, bold = false) {
  const line = parent.addText(title)
  line.font = bold ? Font.boldSystemFont(size) : Font.systemFont(size)
  line.textColor = new Color(color)
  line.lineLimit = 1
  line.minimumScaleFactor = 0.85
  return line
}

function icon(parent, name, color, size) {
  const symbol = SFSymbol.named(name) || SFSymbol.named('star.fill')
  const image = parent.addImage(symbol.image)
  image.imageSize = new Size(size, size)
  image.tintColor = new Color(color)
}

function render(data, offline = false) {
  const widget = new ListWidget()
  const small = config.widgetFamily === 'small'
  const large = ['large', 'extraLarge'].includes(config.widgetFamily)
  const now = Date.now()
  widget.backgroundColor = new Color('#171824')
  widget.setPadding(10, 12, 10, 12)
  widget.url = data ? data.server + '/' : URLScheme.forRunningScript()
  widget.refreshAfterDate = new Date(now + (offline ? 5 : 20) * 60000)
  const header = widget.addStack()
  header.centerAlignContent()
  icon(header, 'heart.fill', pink, 13)
  header.addSpacer(5)
  text(header, 'Миссии' + (data ? ' · ' + data.count : ''), 14, '#FFFFFF', true)
  header.addSpacer()
  if (offline) icon(header, 'wifi.slash', '#FFD67D', 14)
  if (!data || !data.count) {
    widget.addSpacer()
    text(widget, data ? 'Всё готово' : 'Войти в Sidequest', 14, '#FFFFFF', true)
    text(widget, data ? 'Нет активных миссий' : 'Нажмите для входа', 11, muted).lineLimit = 2
    widget.addSpacer()
    return widget
  }
  const visible = data.rows.slice(0, small ? 1 : large ? 6 : 3)
  for (const m of visible) {
    widget.addSpacer()
    const row = widget.addStack()
    const link = data.server + '/?mission=' + m.id
    const [name, color] = categories[m.type] || categories.other
    if (small) {
      widget.url = link
      row.layoutVertically()
      icon(row, name, color, 19)
      row.addSpacer(4)
    } else {
      row.url = link
      row.centerAlignContent()
      icon(row, name, color, large ? 20 : 16)
      row.addSpacer(10)
    }
    const body = row.addStack()
    body.layoutVertically()
    text(body, m.title, large || small ? 15 : 13, '#FFFFFF', true).lineLimit = small ? 2 : 1
    const meta = [deadline(m.due, data.zone, now), m.place].filter(Boolean).join(' · ')
    text(body, meta, large ? 12 : 11, m.due && m.due < now ? '#FF8C9F' : muted).lineLimit = small ? 2 : 1
    if (!small) row.addSpacer()
  }
  if (large) {
    widget.addSpacer()
    const more = data.count - visible.length
    const clock = new Date(data.updated).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
    text(widget, (more ? 'Ещё ' + more + '   ·   ' : '') + 'Обновлено в ' + clock, 11, muted)
  }
  return widget
}

async function notice(message) {
  const alert = new Alert()
  alert.title = 'Sidequest'
  alert.message = message
  alert.addAction('ОК')
  await alert.presentAlert()
}

async function login() {
  const form = new Alert()
  form.title = 'Sidequest'
  form.message = 'Укажите HTTPS-адрес своего сервера без пути. Пароль нужен только для входа.'
  form.addTextField('https://example.org', defaultServer)
  form.addTextField('Логин', '')
  form.addSecureTextField('Пароль', '')
  form.addAction('Войти')
  form.addCancelAction('Отмена')
  if (await form.presentAlert() !== 0) return
  const server = origin(form.textFieldValue(0))
  const login = form.textFieldValue(1).trim()
  const password = form.textFieldValue(2)
  if (!server || !login || !password) return notice('Проверьте HTTPS-адрес, логин и пароль.')
  let data
  try {
    data = await request(server, 'login', null, { login, password })
  } catch {
    return notice('Не удалось подключиться. Проверьте адрес сервера и сеть.')
  }
  if (!data) return notice('Неверный логин или пароль.')
  Keychain.set(key, JSON.stringify(data))
  await render(data).presentMedium()
}

async function main() {
  const cached = Keychain.contains(key) ? JSON.parse(Keychain.get(key)) : null
  if (!cached) {
    if (config.runsInWidget) Script.setWidget(render(null))
    else await login()
    return
  }
  if (!config.runsInWidget) {
    const menu = new Alert()
    menu.title = 'Sidequest'
    menu.message = cached.server
    menu.addAction('Обновить и посмотреть')
    menu.addDestructiveAction('Выйти')
    menu.addCancelAction('Отмена')
    const action = await menu.presentAlert()
    if (action < 0) return
    if (action === 1) {
      Keychain.remove(key)
      try {
        await request(cached.server, 'logout', cached.cookie, {})
      } catch {
        await notice('Данные удалены с телефона. Сервер не подтвердил выход.')
      }
      return
    }
  }
  let data
  try {
    data = await request(cached.server, 'state', cached.cookie)
  } catch {
    if (config.runsInWidget) Script.setWidget(render(cached, true))
    else await notice('Нет связи с Sidequest. Виджет показывает последние данные.')
    return
  }
  // An old refresh must not resurrect a session after logout or an account change.
  if (!Keychain.contains(key) || JSON.parse(Keychain.get(key)).cookie !== cached.cookie) return
  if (data) Keychain.set(key, JSON.stringify(data))
  else Keychain.remove(key)
  if (config.runsInWidget) Script.setWidget(render(data))
  else if (data) await render(data).presentMedium()
  else await login()
}

await main()
Script.complete()
