import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import { chromium } from 'playwright'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { account } from './legacy/db.js'
import { fixture, server as rust } from './rust-app.js'
import { createMission } from './legacy/missions.js'
import { layout, saveLayout } from './legacy/settings.js'

const db = fixture()
await account(db, 'one', 'Саша', 'password-1')
await account(db, 'two', 'Катя', 'password-2')
const token = 'local:browser-test'
const server = await rust(db, { token, publicUrl: 'https://missions.example.org' })
const url = server.url
const browser = await chromium.launch({
  channel: process.env.CHROME_CHANNEL || (existsSync(chromium.executablePath()) ? 'chromium' : 'chrome'),
  args: ['--enable-unsafe-swiftshader'],
})
const errors = []
async function login(login, password, width, height, address = url) {
  const page = await browser.newPage({
    viewport: { width, height },
    isMobile: width < 600,
    hasTouch: width < 600,
  })
  page.setDefaultTimeout(20500)
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('https://api.open-meteo.com/**', (r) =>
    r.fulfill({
      json: {
        current: { weather_code: 71, is_day: 1, temperature_2m: -5.2 },
        daily: { sunrise: [Date.now() / 1000 - 7200], sunset: [Date.now() / 1000 + 7200] },
        timezone: 'Europe/Moscow',
      },
    }),
  )
  await page.route('https://photon.komoot.io/**', (r) => {
    const params = new URL(r.request().url()).searchParams
    const ozon = params.get('q') === 'Ozon'
    return r.fulfill({
      json: {
        features: [
          {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [30.325, 59.934] },
            properties: {
              name: ozon ? 'Ozon' : 'Аптека',
              osm_value: ozon ? 'outpost' : 'pharmacy',
              osm_key: 'shop',
              street: 'Марата',
              housenumber: '4',
            },
          },
        ],
      },
    })
  })
  await page.goto(address)
  await page.getByLabel('Логин').fill(login)
  await page.getByLabel('Пароль').fill(password)
  await click(page, 'Войти')
  await page.getByRole('heading', { name: /миссии/i }).waitFor()
  return page
}
const click = (page, name) => page.getByRole('button', { name, exact: true }).click()
const row = (page, title) => page.locator('.row').filter({ hasText: title })
async function fits(page) {
  for (const el of await page.locator('.panel,.scroll,.mapTop').all()) {
    const [name, sw, cw] = await el.evaluate((e) => [e.className, e.scrollWidth, e.clientWidth])
    assert.ok(sw <= cw + 1, 'Unexpected horizontal scroll in ' + name + ' ' + sw + '/' + cw)
  }
}
async function ticket(page) {
  await page.waitForFunction(() => {
    const card = document.querySelector('.card-detail')
    if (!card || getComputedStyle(card).visibility !== 'visible') return false
    const c = card.getBoundingClientRect()
    return (
      card.querySelector('.missionBadge') &&
      !document.querySelector('.pin.highlighted') &&
      document.querySelectorAll('aside.panel').length === 1 &&
      c.top >= 3 &&
      c.left >= 3 &&
      c.right <= innerWidth - 3 &&
      c.bottom <= innerHeight - 3
    )
  })
  const panel = page.locator('.card-detail .panel')
  await panel.waitFor()
  await panel.evaluate((el) => Promise.all(el.getAnimations().map((anim) => anim.finished.catch(() => {}))))
  await fits(page)
}
const centerHome = (page) => page.locator('.tools button[aria-label="Дом"]').click()
const onFloor = (page, level) => page.locator(`.city[data-floor="${level}"][aria-busy="false"]`).waitFor()
const refresh = (page) => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
async function checkPreview(page, id) {
  const { version } = db.prepare('SELECT version FROM missions WHERE id=?').get(id)
  const response = await page.request.post(url + '/api/preview', {
    headers: { 'X-Sidequest': '1' },
    data: { id, version },
  })
  assert.equal(response.status(), 200)
  const jpeg = db.prepare('SELECT jpeg FROM previews WHERE mission=?').get(id)?.jpeg
  assert.ok(jpeg && jpeg.length > 10000, 'Missing preview for mission ' + id)
  assert.equal(await response.json(), Buffer.from(jpeg).toString('base64'))
  const decoded = await page.evaluate(async (data) => {
    const img = new Image()
    img.src = 'data:image/jpeg;base64,' + data
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = img.width
    canvas.height = img.height
    const context = canvas.getContext('2d')
    context.drawImage(img, 0, 0)
    // Decode the stored JPEG, including the two previously missing indicators.
    const pink = context.getImageData(643, 32, 45, 44).data
    const stamp = context.getImageData(85, 32, 143, 43).data
    const hasHeart = pink.some((r, i) => i % 4 === 0 && r > 220 && pink[i + 1] < 175 && pink[i + 2] > 130)
    const hasStamp = stamp.some((r, i) => i % 4 === 0 && r > 225 && stamp[i + 1] > 225 && stamp[i + 2] > 225)
    return [img.width, img.height, hasHeart, hasStamp]
  }, Buffer.from(jpeg).toString('base64'))
  assert.deepEqual(decoded, [720, 720, true, true])
}
async function checkPrinterEdit() {
  const data = fixture()
  await account(data, 'one', 'Саша', 'password-1')
  await account(data, 'two', 'Катя', 'password-2')
  const home = { name: 'Дом', lat: 59.934, lng: 30.325 }
  const plan = JSON.parse(await readFile('server/example.json', 'utf8'))
  const living = plan.floors[0].rooms.find((r) => r.id === 'living')
  living.objects.push({
    id: 'printer',
    name: '3D-принтер',
    type: 'printer3d',
    x: 2,
    y: 3,
    w: 0.46,
    h: 0.5,
  })
  saveLayout(data, { version: 0, plan: { ...plan, home } })
  const task = { type: 'other', title: 'Печать', assignee: 2 }
  const id = createMission(data, 1, { ...task, place: home })
  const inside = { version: 1, level: 3, room: 'living', object: 'printer' }
  createMission(data, 1, { ...task, title: 'Проверить катушку', inside })
  const web = await rust(data)
  try {
    const page = await login('one', 'password-1', 1280, 800, web.url)
    await row(page, task.title).click()
    await click(page, 'Редактировать миссию')
    await page.getByPlaceholder('Название миссии').fill('Напечатать деталь')
    await page.locator('.location button').first().click()
    await page.locator('.pin.home').click()
    await page.locator('.card-place').waitFor()
    await click(page, 'План дома')
    await onFloor(page, 3)
    await page.locator('.homeControls .chips').getByText('Гостиная').click()
    const printer = page.locator('.indoorMarkers').getByRole('button', { name: '3D-принтер' })
    await printer.click()
    await click(page, 'Выбрать место')
    // The map picker can also start on an already zoomed-in floor.
    await page.locator('.location button').first().click()
    await onFloor(page, 3)
    await printer.click()
    await click(page, 'Выбрать место')
    assert.match(await page.locator('.editorTitle').innerText(), /Гостиная · 3D-принтер/)
    assert.equal(await page.getByPlaceholder('Название миссии').inputValue(), 'Напечатать деталь')
    await click(page, 'Сохранить изменения')
    await page.locator('.insideInfo').filter({ hasText: '3D-принтер' }).waitFor()
    const saved = JSON.parse(data.prepare('SELECT details FROM missions WHERE id=?').get(id).details)
    assert.equal(saved.place, null)
    assert.deepEqual(saved.inside, { ...inside, label: 'Гостиная · 3D-принтер' })
    assert.equal(saved.title, 'Напечатать деталь')
    assert.equal(data.prepare('SELECT count(*) AS n FROM missions').get().n, 2)
    await page.close()
    console.log('Web edit moves the original mission from the home address to an occupied 3D printer OK')
  } finally {
    web.close()
    data.close()
  }
}
async function checkGlobe(page) {
  // Break both the detailed tiles and their immediate parents on one meridian.
  let blocked = 0
  await page.route(/\/(lights|marble)-[12]-\d-0\.jpg$/, (route) => {
    blocked++
    return route.abort()
  })
  await page.route('https://gibs.earthdata.nasa.gov/**', (route) => route.abort())
  await page.evaluate(() => {
    const bitmap = window.createImageBitmap.bind(window)
    window.createImageBitmap = (source, ...args) => {
      if (source instanceof HTMLCanvasElement && source.width === 1024 && source.height === 1024) {
        const ctx = source.getContext('2d')
        window.globePixels = Array.from({ length: 16 }, (_, i) =>
          Array.from(ctx.getImageData(128 + (i % 4) * 256, 128 + Math.floor(i / 4) * 256, 1, 1).data),
        )
      }
      return bitmap(source, ...args)
    }
  })
  await page.getByRole('button', { name: 'Вся планета' }).click()
  await page.waitForFunction(() => window.globePixels)
  assert.ok(blocked > 0)
  const pixels = await page.evaluate(() => window.globePixels)
  assert.ok(pixels.every(([r, g, b, a]) => a === 255 && r + g + b > 0))
  console.log('Globe has a complete day/night texture despite missing tiles OK')
}

async function checkCluster() {
  const places = fixture()
  places.exec("INSERT INTO users(login,name,password) VALUES ('one','Саша',''), ('two','Катя','')")
  const home = { name: 'Дом', lat: 59.934, lng: 30.325 }
  const office = { ...home, name: 'Офис', lng: 30.32525 }
  const save = places.prepare('INSERT INTO places VALUES (?,?)')
  save.run('home', JSON.stringify(home))
  save.run('work1', JSON.stringify(office))
  const demo = await rust(places)
  const key = 'a'.repeat(64)
  places
    .prepare('INSERT INTO sessions VALUES(?,1,?)')
    .run(createHash('sha256').update(key).digest('hex'), Date.now() + 60000)
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 820 } })
    await page.context().addCookies([{ url: demo.url, name: 'sidequest', value: key }])
    await page.goto(demo.url)
    const circle = page.locator('.pin.nearby')
    await circle.locator('svg').waitFor()
    assert.equal(await circle.innerText(), '')
    // Four addresses, including an empty office, with three active missions.
    for (const [type, place] of [
      ['coffee', home],
      ['shopping', { ...home, name: 'Магазин', lat: 59.93412 }],
      ['parcel', { ...office, name: 'Пункт выдачи', lat: 59.93412 }],
    ]) {
      createMission(places, 1, { type, title: place.name, assignee: 2, place })
    }
    await refresh(page)
    await page.getByRole('button', { name: 'Приблизить места · Активных миссий: 3' }).waitFor()
    assert.equal(await circle.innerText(), '3')
    assert.equal(await circle.locator('svg').count(), 0)
    assert.equal(await page.locator('.pin.home').count(), 0)
    assert.equal(await circle.locator('span').evaluate((el) => getComputedStyle(el).borderRadius), '50%')
    createMission(places, 1, { type: 'other', title: 'Вторая дома', assignee: 2, place: home })
    await refresh(page)
    await page.getByRole('button', { name: 'Приблизить места · Активных миссий: 4' }).waitFor()
    assert.equal(await circle.innerText(), '4')
    await circle.click()
    await page.locator('.city[aria-busy="false"] .pin.home.hasMission').waitFor()
    assert.equal(await page.locator('.pin.home .pinCount').innerText(), '2')
    assert.equal(await page.locator('.pin.work,.pin.shopping,.pin.parcel').count(), 3)
    assert.equal(await page.locator('.pin.nearby').count(), 0)
    await checkGlobe(page)
    await page.close()
    console.log('Mixed cluster counts active missions and splits into home, office, shop and pickup OK')
  } finally {
    demo.close()
    places.close()
  }
}
try {
  const a = await login('one', 'password-1', 375, 760)
  const b = await login('two', 'password-2', 1240, 780)
  await fits(a)
  await click(a, 'Свернуть список')
  await click(a, 'Развернуть список')
  await click(a, 'Профиль')
  const preview = {
    schema: 1,
    east: -3,
    north: 7,
    angle: 51,
    floorHeight: 3,
    home: { name: 'Тестовый дом', lat: 60, lng: 30 },
    floors: [
      { level: 6, rooms: [{ id: 'room', name: 'Кабинет', x: 0, y: 0, w: 4, h: 3, color: 2, objects: [] }] },
    ],
  }
  await a.getByLabel('Файл планировки').setInputFiles({
    name: 'home.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(preview)),
  })
  await a.getByRole('combobox', { name: 'Комната', exact: true }).selectOption('room')
  await click(a, 'Стены и проёмы')
  await click(a, 'Добавить угол')
  await a.getByLabel('Угол Y, м').fill('0.5')
  await click(a, 'Проём')
  assert.deepEqual(await a.getByLabel('Тип проёма').locator('option').allTextContents(), [
    'Проход',
    'Окно',
    'Перила',
  ])
  assert.equal(await a.getByLabel('Петли').count(), 0)
  assert.equal(await a.getByLabel('Открытие, °').count(), 0)
  await a.getByLabel('Ширина проёма, м').fill('0.95')
  await a.getByLabel('Отступ, м', { exact: true }).fill('0.25')
  await fits(a)
  await click(a, 'К комнате')
  await click(a, 'Повернуть 90°')
  await click(a, 'Приблизить')
  await centerHome(a)
  const download = a.waitForEvent('download')
  await click(a, 'Скачать JSON')
  const modified = JSON.parse(await readFile(await (await download).path()))
  assert.deepEqual(modified.home, preview.home)
  assert.equal(modified.angle, preview.angle)
  const [office] = modified.floors[0].rooms
  assert.deepEqual(office.outline, [
    [3, 0],
    [2.5, 2],
    [3, 4],
    [0, 4],
    [0, 0],
  ])
  assert.deepEqual(office.openings, [{ type: 'passage', edge: 1, width: 0.95, offset: 0.25 }])
  await click(a, 'Закрыть')
  await click(a, 'Выйти без сохранения')
  await a.locator('.dashboard.list .city[aria-busy="false"]').waitFor()
  assert.equal(db.prepare("SELECT count(*) n FROM places WHERE slot='home'").get().n, 0)
  assert.equal(db.prepare('SELECT count(*) n FROM layouts').get().n, 0)
  console.log('Home preview without a pin, angled wall, open passage, rotation and JSON export OK')
  await click(a, 'Профиль')
  await a.locator('.profile .placeRow').getByRole('button', { name: /Дом/ }).click()
  await a.locator('.city canvas').tap({ position: { x: 140, y: 205 } })
  await a.getByLabel('Название места').fill('Наша квартира')
  await click(a, 'Выбрать место')
  await a.getByText('Наша квартира', { exact: true }).waitFor()
  await click(a, 'Закрыть')
  console.log('Home saved from a tap')
  await click(a, 'Новая миссия')
  await click(a, 'Тренировка')
  assert.equal(await a.locator('.who .selected').innerText(), 'Вместе')
  assert.equal(await a.getByPlaceholder('Название миссии').inputValue(), 'Сходить на тренировку')
  await click(a, 'Подарки')
  assert.equal(await a.getByPlaceholder('Название миссии').inputValue(), 'Купить подарок')
  await click(a, 'Покупки')
  await a.getByPlaceholder('Продукт и количество').fill('Сыр')
  await click(a, 'Добавить покупку')
  await click(a, 'Если будет')
  await a.getByPlaceholder('Продукт и количество').fill('Инжир')
  await click(a, 'Указать на карте')
  await a.locator('.city canvas').tap({ position: { x: 140, y: 250 } })
  await a.getByLabel('Название места').fill('Магазин')
  await click(a, 'Выбрать место')
  assert.equal(await a.getByPlaceholder('Продукт и количество').inputValue(), 'Инжир')
  // A date and time must be saved without first selecting a relative deadline or pressing Done.
  await click(a, 'Выбрать дату')
  await click(a, 'Следующий месяц')
  const target = new Date()
  target.setMonth(target.getMonth() + 1, 11)
  target.setHours(18, 35, 0, 0)
  await click(a, target.toLocaleDateString('ru', { day: 'numeric', month: 'long', year: 'numeric' }))
  const hours = a.getByRole('spinbutton', { name: 'Часы' })
  const minutes = a.getByRole('spinbutton', { name: 'Минуты' })
  await hours.pressSequentially('18')
  await minutes.pressSequentially('35')
  await a.getByRole('button', { name: '18:35', exact: true }).waitFor()
  await fits(a)
  await click(a, 'Создать миссию')
  await row(a, 'Купить продукты').waitFor()
  const storedDue = (id) =>
    JSON.parse(db.prepare('SELECT details FROM missions WHERE id=?').get(id).details).due
  assert.equal(storedDue(1), +target)
  await b.goto(url + '/?mission=1')
  await ticket(b)
  // Panning the card out of view closes it without resetting the camera.
  await b.mouse.move(40, 240)
  await b.mouse.down()
  await b.mouse.move(665, 240, { steps: 12 })
  await b.mouse.up()
  await b.locator('.dashboard.list').waitFor()
  // After panning away, the marker should travel before the card appears.
  await b.evaluate(() => {
    window.flightPositions = new Set()
    function track() {
      const card = document.querySelector('.card-detail.attached')
      if (card?.classList.contains('arrived')) return
      if (card) window.flightPositions.add(Math.round(card.getBoundingClientRect().left))
      requestAnimationFrame(track)
    }
    track()
  })
  await row(b, 'Купить продукты').click()
  await ticket(b)
  assert.ok((await b.evaluate(() => window.flightPositions.size)) >= 2)
  assert.equal(await b.getByText('Принять миссию').count(), 0)
  await click(b, 'Редактировать миссию')
  assert.equal(await b.locator('.who .selected').innerText(), 'Я')
  await b.getByPlaceholder('Название миссии').fill('Купить сыр')
  await click(b, 'Вместе')
  await click(b, 'Сохранить изменения')
  await b.getByRole('heading', { name: 'Купить сыр' }).waitFor()
  await ticket(b)
  assert.equal(storedDue(1), +target)
  assert.equal(await b.getByLabel('Отменить миссию').count(), 0)
  assert.ok(await b.getByRole('button', { name: /Осталось обязательных/ }).isDisabled())
  await b.getByRole('checkbox', { name: 'Сыр' }).click()
  await click(b, 'Завершить миссию')
  await b.getByText('Миссия выполнена!').waitFor()
  await a.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await row(a, 'Купить сыр').waitFor({ state: 'detached' })
  await click(a, 'История')
  await row(a, 'Купить сыр').click()
  await ticket(a)
  assert.equal(await a.getByRole('checkbox', { name: 'Инжир' }).getAttribute('aria-checked'), 'false')
  await click(a, 'Повторить миссию')
  await a.locator('.location').getByText('Магазин', { exact: true }).waitFor()
  await click(a, 'Закрыть')
  console.log('Two devices, shopping, deep link, history and repeat OK')
  await a.setViewportSize({ width: 320, height: 568 })
  await click(a, 'Новая миссия')
  await a.getByPlaceholder('Название миссии').fill('Два рафа')
  await a.locator('.chips').getByText('Дом', { exact: true }).click()
  await fits(a)
  await click(a, 'Создать миссию')
  await row(a, 'Два рафа').waitFor()
  await a.locator('.pin.home.hasMission').waitFor()
  await row(a, 'Два рафа').click()
  await ticket(a)
  await click(a, 'Редактировать миссию')
  assert.equal(await a.getByPlaceholder('Название миссии').inputValue(), 'Два рафа')
  await a.getByPlaceholder('Название миссии').fill('Два латте')
  await click(a, 'Время')
  await hours.press('Home')
  await minutes.press('Home')
  await a.getByRole('button', { name: '00:00', exact: true }).waitFor()
  const midnight = new Date()
  midnight.setDate(midnight.getDate() + 1)
  midnight.setHours(0, 0, 0, 0)
  await fits(a)
  await click(a, 'Сохранить изменения')
  await a.getByRole('heading', { name: 'Два латте' }).waitFor()
  await ticket(a)
  assert.equal(storedDue(2), +midnight)
  assert.equal(db.prepare('SELECT count(*) n FROM missions').get().n, 2)
  await click(a, 'Отменить миссию')
  await click(a, 'Да, отменить миссию')
  await a.getByText('Миссия отменена').waitFor()
  await a.locator('.pin.home:not(.hasMission)').waitFor()
  await click(a, 'Профиль')
  await click(a, 'Выйти')
  await a.getByLabel('Логин').waitFor()
  console.log('Small phone, home preset, cancellation and logout OK')
  const auth_date = String(Math.floor(Date.now() / 1000))
  const user = JSON.stringify({ id: 12345 })
  const secret = createHmac('sha256', 'WebAppData').update(token).digest()
  const hash = createHmac('sha256', secret)
    .update('auth_date=' + auth_date + '\nuser=' + user)
    .digest('hex')
  const initData = new URLSearchParams({ auth_date, user, hash }).toString()
  await a.route('https://telegram.org/js/telegram-web-app.js*', (r) =>
    r.fulfill({
      contentType: 'application/javascript',
      body: `window.Telegram={WebApp:{
      initData:${JSON.stringify(initData)},ready(){},expand(){},isVersionAtLeast(){return true},
      disableVerticalSwipes(){},setHeaderColor(){},requestWriteAccess(accept){accept(true)}
    }}`,
    }),
  )
  await a.goto(url + '?mission=1#tgWebAppData=' + encodeURIComponent(initData))
  await a.getByLabel('Логин').fill('one')
  await a.getByLabel('Пароль').fill('password-1')
  await click(a, 'Войти')
  await click(a, 'Повторить миссию')
  await click(a, 'Закрыть')
  await click(a, 'Профиль')
  const alerts = a.getByRole('switch', { name: 'Новые миссии' })
  const reminders = a.getByRole('switch', { name: 'Напоминания о сроках' })
  assert.equal(await alerts.getAttribute('aria-checked'), 'true')
  assert.equal(await reminders.getAttribute('aria-checked'), 'true')
  await alerts.click()
  await a.getByRole('switch', { name: 'Новые миссии', checked: false }).waitFor()
  assert.equal(await reminders.getAttribute('aria-checked'), 'true')
  assert.equal(db.prepare('SELECT reminders FROM notification_settings WHERE user=1').get().reminders, 1)
  const other = await browser.newPage({ viewport: { width: 480, height: 800 } })
  const next = String(Number(auth_date) - 1)
  const signed = createHmac('sha256', secret)
    .update('auth_date=' + next + '\nuser=' + user)
    .digest('hex')
  const launch = new URLSearchParams({ auth_date: next, user, hash: signed }).toString()
  await other.route('https://telegram.org/js/telegram-web-app.js*', (r) =>
    r.fulfill({
      contentType: 'application/javascript',
      body: `window.Telegram={WebApp:{
    platform:'tdesktop',ready(){},expand(){},isVersionAtLeast(){return true},disableVerticalSwipes(){},setHeaderColor(){},
    requestFullscreen(){window.fullscreenRequested=true}
  }}`,
    }),
  )
  await other.goto(url + '/#tgWebAppData=' + encodeURIComponent(launch))
  await click(other, 'На весь экран')
  assert.equal(await other.evaluate(() => window.fullscreenRequested), true)
  await other.setViewportSize({ width: 1200, height: 800 })
  await click(other, 'Профиль')
  await other.getByRole('switch', { name: 'Новые миссии', checked: false }).waitFor()
  await other.getByRole('switch', { name: 'Напоминания о сроках', checked: true }).waitFor()
  await other.close()
  assert.equal(await a.getByText('Войти как Катя').count(), 0)
  assert.equal(await a.locator('.demoLabel').count(), 0)
  await click(a, 'Закрыть')
  await click(a, 'Погода и время суток')
  await a.getByText('Снег · -5°C').waitFor()
  for (const [text, theme] of [
    ['Восход', 'sunrise'],
    ['День', 'day'],
    ['Закат', 'sunset'],
    ['Ночь', 'night'],
    ['Сумерки', 'dusk'],
    ['Авто', 'day'],
  ]) {
    await click(a, text)
    await a.locator('.dashboard.sky-' + theme).waitFor()
  }
  await click(a, 'Закат')
  for (const effect of ['clear', 'clouds', 'overcast', 'fog', 'drizzle', 'rain', 'storm', 'snow']) {
    await a.locator('.skyField select').selectOption(effect)
    await a.locator('.sky-sunset .atmosphere.' + effect).waitFor()
  }
  await a.getByLabel('Время на карте').fill('14:37')
  await a.locator('.skyMenu small').filter({ hasText: '14:37' }).waitFor()
  await click(a, 'Вернуть реальное время и погоду')
  await a.locator('.sky-day .atmosphere.snow').waitFor()
  await click(a, 'Погода и время суток')
  await a.getByLabel('Поиск мест и адресов').focus()
  await click(a, 'ПВЗ Ozon')
  await a.locator('.results button').filter({ hasText: 'Марата' }).first().click()
  await a.locator('.venueHead h2').waitFor()
  assert.equal(await a.locator('.venueHead h2').textContent(), 'Ozon')
  assert.equal(await a.locator('.pin.cursor').count(), 0)
  await click(a, 'Создать здесь миссию')
  assert.equal(await a.locator('.presets .selected').innerText(), 'ПВЗ')
  assert.equal(await a.locator('.presets button').count(), 10)
  await a.getByPlaceholder('Название миссии').fill('Посылка с сюрпризом')
  await a.locator('.editor textarea').fill('Вторая полка')
  await click(a, 'Аптека')
  await a.getByPlaceholder('Название и количество').fill('Пакет')
  await click(a, 'Добавить пункт')
  await click(a, 'Погулять')
  await click(a, 'Поесть')
  await click(a, 'Свидание')
  assert.equal(await a.locator('.who .selected').innerText(), 'Вместе')
  assert.equal(await a.locator('.buy span').innerText(), 'Пакет')
  assert.equal(await a.getByPlaceholder('Название миссии').inputValue(), 'Посылка с сюрпризом')
  assert.equal(await a.locator('.editor textarea').inputValue(), 'Вторая полка')
  await fits(a)
  await click(a, 'ПВЗ')
  await click(a, 'Вместе')
  const slider = a.getByRole('slider', { name: 'Сердечность' })
  assert.equal(await slider.inputValue(), '2')
  await slider.scrollIntoViewIfNeeded()
  const track = await slider.boundingBox()
  for (const value of [1, 3, 2]) {
    await a.touchscreen.tap(track.x + ((value - 0.5) * track.width) / 3, track.y + track.height / 2)
    assert.equal(await slider.inputValue(), String(value))
  }
  assert.equal(await a.locator('.warmthScale .lucide-heart').count(), 3)
  assert.equal(await a.locator('.presets .lucide-heart').getAttribute('fill'), 'none')
  await slider.press('ArrowRight')
  assert.equal(await slider.inputValue(), '3')
  assert.equal(await a.locator('.warmthScale .active svg > path').count(), 4)
  const fixture = await a.screenshot({ clip: { x: 10, y: 15, width: 280, height: 260 } })
  await a
    .getByLabel('Выбрать фото')
    .setInputFiles({ name: 'ticket.png', mimeType: 'image/png', buffer: fixture })
  await click(a, 'Открыть изображение')
  await a.waitForFunction(() => document.querySelector('dialog img')?.naturalWidth === 280)
  await click(a, 'Закрыть фото')
  await click(a, 'Создать миссию')
  await row(a, 'Посылка с сюрпризом').waitFor()
  await b.goto(url)
  await b.locator('.pinPreview').filter({ hasText: 'Посылка с сюрпризом' }).waitFor()
  await b.locator('.pinPreview').filter({ hasText: 'Посылка с сюрпризом' }).click()
  await ticket(b)
  await b.setViewportSize({ width: 830, height: 590 })
  await ticket(b)
  await click(b, 'Закрыть')
  await b.locator('.dashboard.list').waitFor()
  await row(b, 'Посылка с сюрпризом').click()
  await ticket(b)
  assert.equal(await b.locator('.detailsIntro .warmth').getAttribute('aria-label'), 'Сердечность 3 из 3')
  assert.equal(await b.getByRole('button', { name: 'Сердечко' }).count(), 0)
  await click(b, 'Открыть изображение')
  await b.waitForFunction(() => document.querySelector('dialog img')?.naturalWidth === 280)
  await click(b, 'Увеличить')
  assert.ok(
    await b.locator('.photoViewport').evaluate((el) => el.scrollWidth > el.clientWidth && el.scrollLeft > 0),
  )
  await click(b, 'Вписать')
  await b.keyboard.press('Escape')
  await b.locator('dialog').waitFor({ state: 'detached' })
  assert.equal(await b.getByText('Я в деле').count(), 0)
  await b.getByRole('button', { name: /Осталось обязательных/ }).waitFor()
  await refresh(a)
  await row(a, 'Посылка с сюрпризом').filter({ hasText: 'В работе' }).click()
  await ticket(a)
  await a.getByRole('checkbox', { name: 'Пакет' }).click()
  await click(a, 'Завершить миссию')
  await a.getByText('Миссия выполнена!').waitFor()
  assert.equal(db.prepare('SELECT count(*) n FROM photos').get().n, 0)
  await refresh(b)
  await b.getByRole('button', { name: 'Повторить миссию' }).waitFor()
  assert.equal(await b.locator('.viewPhoto').count(), 0)
  await click(b, 'Повторить миссию')
  assert.equal(await b.locator('.viewPhoto').count(), 0)
  await click(b, 'Закрыть')
  await click(b, 'Новая миссия')
  await click(b, 'Поесть')
  await click(b, 'С собой')
  assert.equal(await b.locator('.who .selected').innerText(), 'Саша')
  await click(b, 'Ужин')
  assert.equal(await b.getByPlaceholder('Название миссии').inputValue(), 'Ужин вдвоём')
  await click(b, 'Создать миссию')
  await row(b, 'Ужин').click()
  await b.locator('.missionCard:not(.attached)').waitFor()
  await click(b, 'Добавить вложения')
  await b
    .getByLabel('Выбрать фото')
    .setInputFiles({ name: 'second.png', mimeType: 'image/png', buffer: fixture })
  await b.locator('.viewPhoto').waitFor()
  await click(b, 'Убрать')
  await b.locator('.viewPhoto').waitFor({ state: 'detached' })
  await click(b, 'Закрыть')
  console.log('Single ticket, lighting, pickup search, common fields, shared photo and warmth OK')
  await click(b, 'Важные места')
  await b.getByText('Новочеркасский проспект, 47 к1', { exact: true }).waitFor()
  await click(b, 'Личные')
  const greenery = b.getByRole('switch', { name: /Парки, скверы и аллеи/ })
  assert.equal(await greenery.getAttribute('aria-checked'), 'true')
  await greenery.click()
  await b.locator('.greenPlaces[aria-checked=false]').waitFor()
  await b.getByLabel('Название сети').fill('Кафе у дома')
  await click(b, 'Добавить название')
  await b.getByText('Кафе у дома', { exact: true }).waitFor()
  await click(b, 'Добавить')
  await b.getByLabel('Название места').fill('Моя лавка')
  await b.getByLabel('Категория').selectOption('workout')
  await click(b, 'Фиолетовый')
  await fits(b)
  await click(b, 'Указать на карте')
  await b.locator('.city canvas').click({ position: { x: 420, y: 300 } })
  await click(b, 'Выбрать место')
  await click(b, 'Сохранить место')
  await b.locator('.card-place').waitFor()
  await b.locator('.venueHead h2').getByText('Моя лавка').waitFor()
  await click(b, 'Закрыть')
  await click(b, 'Важные места')
  assert.equal(await greenery.getAttribute('aria-checked'), 'false')
  await click(b, 'Изменить Моя лавка')
  assert.equal(await b.getByLabel('Категория').inputValue(), 'workout')
  assert.equal(await b.locator('.placePalette [aria-pressed=true]').getAttribute('title'), 'Фиолетовый')
  await b.getByLabel('Категория').selectOption('gift')
  await click(b, 'Зелёный')
  const before = await b.locator('.editor small').first().innerText()
  await click(b, 'Переместить на карте')
  await b.locator('.city canvas').click({ position: { x: 550, y: 340 } })
  await click(b, 'Выбрать место')
  assert.notEqual(await b.locator('.editor small').first().innerText(), before)
  await click(b, 'Сохранить место')
  await b.locator('.venueHead h2').getByText('Моя лавка').waitFor()
  await click(b, 'Закрыть')
  await click(b, 'Важные места')
  await b
    .locator('.placeRow button')
    .filter({ hasText: 'Моя лавка' })
    .locator('circle[fill="#148355"]')
    .waitFor()
  await click(b, 'Семейные')
  await click(b, 'Изменить Wildberries')
  await b.getByLabel('Название места').fill('Устаревшая правка')
  await refresh(a)
  await click(a, 'Важные места')
  await click(a, 'Личные')
  assert.equal(await a.getByText('Кафе у дома', { exact: true }).count(), 0)
  assert.equal(await a.getByText('Моя лавка', { exact: true }).count(), 0)
  await click(a, 'Семейные')
  await a.getByLabel('Название сети').fill('Кинотеатр')
  await click(a, 'Добавить название')
  await a.getByText('Кинотеатр', { exact: true }).waitFor()
  await click(a, 'Закрыть')
  await refresh(b)
  await click(b, 'Сохранить место')
  await b.getByText('Список изменился. Откройте его заново.').waitFor()
  await click(b, 'Закрыть')
  await b.getByText('Кинотеатр', { exact: true }).waitFor()
  await b.locator('.placeRow button').filter({ hasText: 'Wildberries' }).first().click()
  await b.locator('.card-place').waitFor()
  assert.equal(await b.locator('.pin.cursor').count(), 0)
  assert.match(
    await b.locator('.card-place a').getAttribute('href'),
    /yandex\.ru\/maps\/\?rtext=~59\.9267308,30\.4133256/,
  )
  await click(b, 'Создать здесь миссию')
  await b.locator('.card-create.attached').waitFor()
  await click(b, 'Закрепить сбоку')
  await b.locator('.card-create.docked').waitFor()
  const docked = await b.locator('.card-create.docked .panel').boundingBox()
  assert.ok(docked.y === 0 && docked.x + docked.width === 830 && docked.height === 590)
  const bottomButton = await b.getByRole('button', { name: 'Создать миссию', exact: true }).boundingBox()
  assert.ok(bottomButton.y + bottomButton.height <= 590)
  await click(b, 'Вернуть к месту')
  assert.equal(await b.getByPlaceholder('Название миссии').inputValue(), 'Забрать заказ из Wildberries')
  await b
    .getByLabel('Выбрать документ')
    .setInputFiles({ name: 'ticket.txt', mimeType: 'text/plain', buffer: Buffer.from('test receipt') })
  await b.getByText('ticket.txt', { exact: false }).first().waitFor()
  await click(b, 'Создать миссию')
  await row(b, 'Забрать заказ из Wildberries').click()
  await ticket(b)
  await checkPreview(b, db.prepare('SELECT max(id) AS id FROM missions').get().id)
  await click(b, 'Ещё миссия здесь')
  await b.getByPlaceholder('Название миссии').fill('Забрать вторую коробку')
  await click(b, 'Создать миссию')
  await b.locator('.pinCount').filter({ hasText: '2' }).waitFor()
  assert.equal(await b.locator('.pin.parcel').count(), 1)
  await b.locator('.pinCount').click()
  await b.locator('.card-place .panel').waitFor()
  assert.equal(await b.locator('.venueBody .indoorTask').count(), 2)
  assert.equal(await b.locator('.pin.highlighted, .pin.cursor').count(), 0)
  assert.equal(await b.getByRole('button', { name: 'Изменить место' }).count(), 1)
  await click(b, 'Ещё миссия здесь')
  assert.equal(await b.getByPlaceholder('Название миссии').inputValue(), 'Забрать заказ из Wildberries')
  await click(b, 'Закрыть')
  await refresh(a)
  await row(a, 'Забрать заказ из Wildberries').click()
  const file = a.waitForEvent('download')
  await a.locator('.documentRow button').first().click()
  assert.equal((await file).suggestedFilename(), 'ticket.txt')
  await click(a, 'Завершить миссию')
  await row(a, 'Забрать вторую коробку').waitFor()
  await row(a, 'Забрать заказ из Wildberries').waitFor({ state: 'detached' })
  assert.equal(await a.locator('.pinCount').count(), 0)
  assert.equal(await a.locator('.pin.parcel').count(), 1)
  assert.equal(db.prepare('SELECT count(*) n FROM documents').get().n, 0)
  await click(a, 'История')
  await row(a, 'Забрать заказ из Wildberries').click()
  assert.equal(await a.locator('.documentRow').count(), 0)
  await click(a, 'Закрыть')
  await click(a, 'Активные')
  console.log(
    'Private and shared favorites, WB placement, two missions on one pin, file delivery and expiry OK',
  )
  await a.setViewportSize({ width: 393, height: 852 })
  await click(a, 'Профиль')
  await click(a, 'Добавить план дома')
  await click(a, 'Взять пример')
  const exporting = a.waitForEvent('download')
  await click(a, 'Скачать JSON')
  const exported = await exporting
  assert.equal(exported.suggestedFilename(), 'sidequest-home.json')
  const buffer = await readFile(await exported.path())
  const saved = JSON.parse(buffer)
  assert.equal(saved.home.name, 'Наша квартира')
  assert.equal(saved.floors[0].rooms[0].objects[1].type, 'sink')
  await click(a, 'Этаж')
  await a.locator('.floorSwitch').getByText('5 этаж', { exact: true }).waitFor()
  await a
    .getByLabel('Файл планировки')
    .setInputFiles({ name: 'plan.json', mimeType: 'application/json', buffer })
  await a.locator('.floorSwitch').getByText('5 этаж', { exact: true }).waitFor({ state: 'detached' })
  const city = await a.locator('.city canvas').elementHandle()
  await a.getByLabel('Номер этажа').fill('5')
  await click(a, 'Сохранить план')
  await a.getByRole('button', { name: 'Редактировать план' }).waitFor()
  await centerHome(a)
  await onFloor(a, 5)
  assert.equal(await a.locator('.floorPlan,.planStage,.roomOnly,[aria-label="Вид сверху"]').count(), 0)
  await a.locator('.floorSwitch').getByText('4 этаж', { exact: true }).click()
  await onFloor(a, 4)
  await a.locator('.floorSwitch').getByText('5 этаж', { exact: true }).click()
  await onFloor(a, 5)
  await a.locator('.homeControls .chips').getByText('Кухня', { exact: true }).click()
  await a.locator('.indoorMarkers button[title="Кофемашина"]').tap()
  await click(a, 'Приготовить кофе')
  assert.equal(await a.locator('.presets .selected').innerText(), 'Кофе')
  assert.equal(await a.getByPlaceholder('Название миссии').inputValue(), 'Приготовить кофе')
  assert.match(await a.locator('.editorTitle').innerText(), /Кухня · Кофемашина/)
  await click(a, 'Создать миссию')
  await row(a, 'Приготовить кофе').waitFor()
  assert.equal(await row(a, 'Приготовить кофе').locator('.tile .lucide-coffee').count(), 1)
  await centerHome(a)
  await onFloor(a, 5)
  await click(a, 'Комнаты')
  await a.locator('.homeControls .chips').getByText('Кухня', { exact: true }).click()
  await a.locator('.indoorMarkers button[title="Раковина"]').tap()
  await click(a, 'Помыть посуду')
  await a.locator('.card-create .missionTarget').waitFor()
  await onFloor(a, 5)
  const marker = await a.locator('.card-create .missionTarget').boundingBox()
  assert.ok(marker.y > 0 && marker.y + marker.height < (await a.locator('.card-create').boundingBox()).y)
  assert.equal(await a.locator('.mapFrame').isVisible(), true)
  assert.ok(await city.evaluate((el) => el === document.querySelector('.city canvas')))
  assert.equal(await a.locator('.presets .selected').innerText(), 'Дома')
  assert.equal(await a.getByPlaceholder('Название миссии').inputValue(), 'Помыть посуду')
  await click(a, 'Через час')
  await a.getByRole('slider', { name: 'Сердечность' }).press('Home')
  await fits(a)
  await click(a, 'Создать миссию')
  await row(a, 'Помыть посуду').waitFor()
  const last = db.prepare('SELECT id,details FROM missions ORDER BY id DESC LIMIT 1').get()
  const roomMission = JSON.parse(last.details)
  assert.equal(roomMission.warmth, 1)
  assert.ok(roomMission.due > Date.now())
  assert.equal(roomMission.inside.object, 'sink')
  assert.equal(roomMission.inside.level, 5)
  assert.equal(roomMission.place, null)
  await checkPreview(a, last.id)
  await click(a, 'Все миссии на карте')
  await a.locator('.pin.home .pinCount').filter({ hasText: '2' }).click()
  const jobs = a.locator('.venueBody .indoorTask')
  await jobs.first().waitFor()
  assert.equal(await jobs.count(), 2)
  await jobs.filter({ hasText: 'Кухня · Кофемашина' }).click()
  await ticket(a)
  assert.equal(await a.locator('.missionBadge .lucide-coffee').count(), 1)
  await click(a, 'Отменить миссию')
  await click(a, 'Да, отменить миссию')
  await a.getByText('Миссия отменена').waitFor()
  await a.locator('.pin.home.hasMission').waitFor()
  assert.equal(await a.locator('.pin.home .pinCount').count(), 0)
  // Only the position has changed. The original task must still appear on the sink.
  const beforeTurn = layout(db)
  saveLayout(db, { version: beforeTurn.version, plan: { ...beforeTurn.plan, angle: 90, north: 4 } })
  assert.equal(roomMission.inside.version, beforeTurn.version)
  assert.equal(layout(db).version, beforeTurn.version + 1)
  await refresh(b)
  await row(b, 'Помыть посуду').waitFor()
  await click(b, 'Все миссии на карте')
  const house = b.locator('.pin.home:not(.nearby)')
  await b.locator('.pin.home[aria-label="Дом · Помыть посуду"]').waitFor()
  const pinColors = () =>
    house.locator('span').evaluate((node) => {
      const { backgroundColor, color } = getComputedStyle(node)
      return [backgroundColor, color]
    })
  const activeColors = await pinColors()
  assert.deepEqual(activeColors, ['rgb(66, 188, 255)', 'rgb(39, 40, 50)'])
  await house.click()
  await ticket(b)
  assert.match(await b.locator('.insideInfo').innerText(), /Кухня · Раковина/)
  await click(b, 'Закрыть')
  await centerHome(b)
  await onFloor(b, 5)
  await b.locator('.indoorMarkers button[aria-label="Помыть посуду"]').click()
  await ticket(b)
  await b.locator('.insideInfo').waitFor()
  assert.equal(await b.locator('.warmth').getAttribute('aria-label'), 'Сердечность 1 из 3')
  assert.equal(await b.locator('.mapFrame').isVisible(), true)
  assert.equal(await b.getByRole('link', { name: 'Маршрут' }).count(), 0)
  await click(b, 'Завершить миссию')
  await b.getByText('Миссия выполнена!').waitFor()
  await row(b, 'Помыть посуду').waitFor({ state: 'detached' })
  await click(b, 'Все миссии на карте')
  await house.waitFor()
  assert.notDeepEqual(await pinColors(), activeColors)
  await click(b, 'История')
  await row(b, 'Помыть посуду').click()
  await ticket(b)
  await click(b, 'Повторить миссию')
  await b.locator('.card-create .missionTarget').waitFor()
  assert.match(await b.locator('.editorTitle').innerText(), /Кухня · Раковина/)
  await click(b, 'Закрыть')
  await click(b, 'Активные')
  await centerHome(b)
  await onFloor(b, 5)
  await b.locator('.interiorBar').waitFor()
  assert.equal(await b.locator('.indoorMarkers button[aria-label="Помыть посуду"]').count(), 0)
  await b.locator('.interiorBar').getByText('4 этаж', { exact: true }).click()
  await onFloor(b, 4)
  const symbols = b.locator('.indoorMarkers button:visible')
  assert.equal(await symbols.count(), 0)
  await click(b, 'Приблизить')
  await onFloor(b, 4)
  const vacuum = b.locator('.indoorMarkers button[aria-label="Пылесос"]')
  await vacuum.hover()
  assert.equal(await symbols.count(), 2)
  assert.equal(await b.locator('.indoorMarkers button[aria-label="Кровать"]').count(), 0)
  async function rotateWithMouse(area, selector) {
    const before = await b.locator(selector).boundingBox()
    const frame = await b.locator(area).boundingBox()
    const x = frame.x + frame.width * 0.65,
      y = frame.y + frame.height * 0.4
    await b.mouse.move(x, y)
    await b.mouse.down({ button: 'right' })
    await b.mouse.move(x + 96, y, { steps: 8 })
    await b.mouse.up({ button: 'right' })
    await b.waitForFunction(
      ({ selector, x, y }) => {
        const after = document.querySelector(selector)?.getBoundingClientRect()
        return after && Math.hypot(after.x - x, after.y - y) > 15
      },
      { selector, x: before.x, y: before.y },
    )
  }
  await rotateWithMouse('.city canvas', '.indoorMarkers button[aria-label="Пылесос"]')
  await onFloor(b, 4)
  const start = await vacuum.boundingBox()
  await vacuum.click()
  await b.getByRole('button', { name: 'Пропылесосить квартиру' }).waitFor()
  await onFloor(b, 4)
  const end = await vacuum.boundingBox()
  assert.ok(Math.hypot(start.x - end.x, start.y - end.y) < 1, 'Selecting an object shifted the camera')
  await click(b, 'Пропылесосить квартиру')
  await b.locator('.card-create .missionTarget').waitFor()
  await onFloor(b, 4)
  const form = await b.locator('.card-create').boundingBox()
  assert.ok(form.y >= 0 && form.y + form.height <= b.viewportSize().height)
  await click(b, 'Закрыть')
  await onFloor(b, 4)
  await vacuum.click()
  await click(b, 'Редактировать план')
  const rooms = b.getByRole('combobox', { name: 'Комната', exact: true })
  await rooms.selectOption('bedroom')
  await click(b, 'Стены и проёмы')
  await onFloor(b, 4)
  // Use projected wall handles to find the bed on the rotated map.
  const [p, q, , s] = await b.locator('.mapGuide [data-wall] circle').evaluateAll((nodes) =>
    nodes.map((el) => {
      const r = el.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    }),
  )
  const dx = s.x - p.x,
    dy = s.y - p.y
  const x = (p.x + q.x) / 2 + dx * 0.18,
    y = (p.y + q.y) / 2 + dy * 0.18
  await click(b, 'К комнате')
  await b.mouse.move(x, y)
  await b.mouse.down()
  await b.mouse.move(x + dx * 0.1, y + dy * 0.1, { steps: 9 })
  await b.mouse.up()
  assert.equal(await b.getByLabel('Название предмета').inputValue(), 'Кровать')
  const bedY = b.getByLabel('Сверху, м')
  assert.ok(Number(await bedY.inputValue()) > 0.4)
  await click(b, 'Отменить правку')
  assert.equal(Number(await bedY.inputValue()), 0.2)
  await rooms.selectOption('bedroom')
  await b.getByLabel('Тип предмета').selectOption('plant')
  await click(b, 'Предмет')
  await b.getByLabel('Название предмета').fill('Фикус')
  await click(b, 'Положение в доме')
  await b.getByLabel('Поворот, °').fill('45')
  await click(b, 'Сохранить план')
  await b.getByRole('button', { name: 'Редактировать план' }).waitFor()
  const ficus = b.getByRole('button', { name: 'Фикус', exact: true })
  assert.equal(await ficus.count(), 0)
  await click(b, 'Редактировать план')
  await rooms.selectOption('bedroom')
  await ficus.waitFor()
  await click(b, 'Закрыть')
  await b.getByRole('button', { name: 'Редактировать план' }).waitFor()
  await click(b, 'Закрыть')
  await click(b, 'История')
  await row(b, 'Помыть посуду').click()
  await ticket(b)
  await onFloor(b, 5)
  assert.match(await b.locator('.insideInfo').innerText(), /Кухня · Раковина/)
  await click(b, 'Закрыть')
  console.log(
    '3D editing, coffee machine, home mission count and colors, retained version and 720px preview OK',
  )
  console.log('Simulated Mini App auto-login, desktop fullscreen and personal notification settings OK')
  const web = await rust(db)
  try {
    const address = web.url + '/#tgWebAppData=test'
    const page = await login('one', 'password-1', 1100, 800, address)
    assert.equal(await page.locator('script[src*="telegram.org"]').count(), 0)
    await click(page, 'Профиль')
    await page.getByText('Выйти', { exact: true }).waitFor()
    assert.equal(await page.getByText(/Telegram|уведомления/i).count(), 0)
    await click(page, 'Закрыть')
    await click(page, 'Новая миссия')
    await click(page, 'Через час')
    await click(page, 'Без срока')
    await click(page, 'Выбрать дату')
    await page.locator('.dueDays [aria-current=date]').click()
    await page.getByRole('spinbutton', { name: 'Часы' }).press('Home')
    await page.getByRole('spinbutton', { name: 'Минуты' }).press('Home')
    await page.getByText('Выберите время в будущем.').waitFor()
    assert.equal(await page.getByRole('button', { name: 'Создать миссию' }).isEnabled(), false)
    await click(page, 'Через 3 ч')
    await page.getByLabel('Без срока').waitFor()
    assert.equal(await page.getByRole('button', { name: 'Создать миссию' }).isEnabled(), true)
    assert.equal(await page.getByText(/Напомнить в Telegram/).count(), 0)
    await page.close()
    console.log('Web-only login, profile and deadline without Telegram OK')
  } finally {
    web.close()
  }
  await checkPrinterEdit()
  await checkCluster()
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
  server.close()
  db.close()
}
