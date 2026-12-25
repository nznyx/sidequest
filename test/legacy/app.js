import { createServer } from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { observe } from './monitoring.js'
import { chatParser } from './chat.js'
import { mcpRoutes } from './oauth.js'
import { verify } from './db.js'
import {
  check,
  place,
  createMission,
  editMission,
  changeMission,
  changeDocument,
  updatePhoto,
  listMissions,
  frequent,
} from './missions.js'
import { updateGeometry } from './geometry-file.js'
import { checkWebhook, telegramId, telegramUpdates, webhookPath, webhookSecret } from './telegram.js'
import { favorites, saveFavorites, layout, saveLayout, notifications, saveNotifications } from './settings.js'

const digest = (value) => createHash('sha256').update(value).digest('hex')
const mime = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html; charset=utf-8',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.md': 'text/plain; charset=utf-8',
}

async function readJson(req, limit) {
  check(
    req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() === 'application/json',
    'Ожидался JSON.',
    415,
  )
  let data = ''
  req.setEncoding('utf8')
  for await (const chunk of req) {
    data += chunk
    check(data.length < limit, 'Слишком большой запрос.', 413)
  }
  let body
  try {
    body = JSON.parse(data)
  } catch {
    check(false)
  }
  check(body && typeof body === 'object')
  return body
}

export function app(
  db,
  { demo = false, token, send, publicUrl, geometryFile, parseChat = chatParser(process.env) } = {},
) {
  let attempts = []
  const bot = !!token && !demo
  const scripts = bot ? ' https://telegram.org' : ''
  const frames = bot ? ' https://web.telegram.org https://*.telegram.org' : ''
  const webhookKey = bot && publicUrl && send && webhookSecret(token, publicUrl)
  const receive = webhookKey && telegramUpdates(db, send, publicUrl, parseChat)
  const secure = Boolean(publicUrl)
  const cookieName = demo ? 'sidequest_demo' : secure ? '__Host-sidequest' : 'sidequest'
  const sessionCookie = new RegExp('(?:^|; *)' + cookieName + '=([a-f0-9]{64})(?:;|$)')
  const sessionUser = (hash) =>
    db.prepare('SELECT user FROM sessions WHERE token=? AND expires>?').get(hash, Date.now())?.user
  const cookie = (key, age) =>
    cookieName +
    '=' +
    key +
    '; HttpOnly; Path=/; Max-Age=' +
    age +
    (secure ? '; Secure; SameSite=None; Partitioned' : '; SameSite=Lax')
  async function authenticate(login, password) {
    const now = Date.now()
    attempts = attempts.filter((time) => now - time < 60000)
    check(attempts.length < 10, 'Слишком много попыток. Подождите минуту.', 429)
    attempts.push(now)
    check(typeof login === 'string' && typeof password === 'string' && password.length <= 256)
    const row = db.prepare('SELECT id,password FROM users WHERE login=?').get(login.trim())
    check(
      (await verify(password, row?.password)) &&
        row &&
        db.prepare('SELECT id FROM users WHERE id=? AND password=?').get(row.id, row.password),
      'Неверный логин или пароль.',
      401,
    )
    return row.id
  }
  const mcp =
    !demo &&
    publicUrl &&
    new URL(publicUrl).protocol === 'https:' &&
    mcpRoutes(db, publicUrl, bot, authenticate, readJson)
  async function handle(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
    res.setHeader(
      'Content-Security-Policy',
      `default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'${scripts}; worker-src 'self' blob:; img-src 'self' blob: data:; connect-src 'self' https://api.open-meteo.com https://tiles.openfreemap.org https://photon.komoot.io https://gibs.earthdata.nasa.gov; frame-ancestors 'self'${frames}; base-uri 'none'; form-action 'self'; object-src 'none'`,
    )
    res.setHeader('Cache-Control', 'no-store')
    const json = (obj) => {
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.end(JSON.stringify(obj))
    }
    try {
      const path = new URL(req.url, 'http://localhost').pathname
      if (mcp && !path.startsWith('/api/') && (await mcp(req, res, path, json)) !== false) return
      if (path === webhookPath) {
        check(receive && req.method === 'POST', 'Нет страницы.', 404)
        checkWebhook(req.headers['x-telegram-bot-api-secret-token'], webhookKey)
        const answer = await receive(await readJson(req, 1024 * 1024))
        return json(answer ?? { ok: true })
      }
      if (!path.startsWith('/api/')) {
        const file = path === '/' ? '/index.html' : path
        check(
          req.method === 'GET' && /^\/(assets\/)?[\w.-]+$/.test(file) && mime[extname(file)],
          'Нет страницы.',
          404,
        )
        const content = await readFile(new URL('../../dist' + file, import.meta.url)).catch(() => null)
        check(content, 'Файл не найден. Выполните npm run build.', 404)
        res.setHeader('Content-Type', mime[extname(file)])
        if (file === '/index.html' && bot)
          return res.end(content.toString().replace('<html ', '<html data-telegram '))
        if (file.startsWith('/assets/')) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
        return res.end(content)
      }
      check(req.headers['x-sidequest'] === '1', 'Недоступно.', 403)
      const route = req.method + ' ' + path
      const key = req.headers.cookie?.match(sessionCookie)?.[1]
      const hash = digest(key || '')
      const now = Date.now()
      let user = sessionUser(hash) ?? (demo ? 1 : null)
      if (!user && route !== 'POST /api/login' && route !== 'GET /api/state')
        check(false, 'Войдите снова.', 401)
      const limits = {
        '/api/missions': 21_200_000,
        '/api/edit': 1_600_000,
        '/api/photo': 2_900_000,
        '/api/document': 5_600_000,
        '/api/layout': 150_000,
        '/api/favorites': 140_000,
      }
      const body = req.method === 'POST' ? await readJson(req, limits[path] || 32768) : null
      if (body && !demo && route !== 'POST /api/login') {
        check(sessionUser(hash) === user, 'Войдите снова.', 401)
      }
      if (route === 'POST /api/login') {
        const tg = bot && body.telegram != null ? telegramId(body.telegram, token, now) : null
        const automatic = tg && body.login === undefined && body.password === undefined
        if (automatic) {
          const linked = db.prepare('SELECT id FROM users WHERE telegram=?').get(tg)
          if (!linked) {
            db.prepare('DELETE FROM sessions WHERE token=?').run(hash)
            res.setHeader('Set-Cookie', cookie('', 0))
            return json(null)
          }
          user = linked.id
        } else if (demo) {
          check([1, 2].includes(body.user))
          user = body.user
        } else {
          user = await authenticate(body.login, body.password)
        }
        if (tg) {
          const signature = new URLSearchParams(body.telegram).get('hash')
          const existing = db.prepare('SELECT telegram FROM users WHERE id=?').get(user).telegram
          check(
            existing === null || existing === tg,
            'У аккаунта уже есть другой Telegram. Сначала отвяжите его в профиле.',
            409,
          )
          check(
            !db.prepare('SELECT id FROM users WHERE telegram=? AND id!=?').get(tg, user),
            'Этот Telegram уже привязан ко второму аккаунту.',
            409,
          )
          db.prepare('DELETE FROM telegram_logins WHERE expires<=?').run(now)
          const fresh = db
            .prepare('INSERT OR IGNORE INTO telegram_logins VALUES (?,?)')
            .run(digest(signature), now + 660000).changes
          check(
            fresh || (existing === tg && sessionUser(hash) === user),
            'Откройте приложение заново через Telegram.',
            403,
          )
          if (existing === null) db.prepare('UPDATE users SET telegram=? WHERE id=?').run(tg, user)
        }
        const secret = randomBytes(32).toString('hex')
        db.prepare('DELETE FROM sessions WHERE token=? OR expires<=?').run(hash, now)
        db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(secret), user, now + 30 * 86400000)
        res.setHeader('Set-Cookie', cookie(secret, 30 * 86400))
      } else if (route === 'POST /api/logout') {
        db.prepare('DELETE FROM sessions WHERE token=?').run(hash)
        res.setHeader('Set-Cookie', cookie('', 0))
        return json(null)
      } else if (!user && route === 'GET /api/state') {
        return json(null)
      } else {
        check(user, 'Войдите снова.', 401)
        const plan = /^GET \/api\/layouts\/(\d+)$/.exec(route)
        if (plan) {
          const result = layout(db, Number(plan[1]))
          check(result.plan, 'План не найден.', 404)
          return json(result)
        }
        const doc = /^GET \/api\/documents\/(\d+)$/.exec(route)
        if (doc) {
          const file = db
            .prepare(
              'SELECT d.name,d.content FROM documents d JOIN missions m ON d.mission=m.id WHERE d.id=? AND m.finished IS NULL AND (m.author=? OR m.assignee=?)',
            )
            .get(doc[1], user, user)
          check(file, 'Вложение недоступно.', 404)
          res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
          res.setHeader('Content-Type', 'application/octet-stream')
          res.setHeader(
            'Content-Disposition',
            "attachment; filename*=UTF-8''" + encodeURIComponent(file.name).replaceAll("'", '%27'),
          )
          return res.end(file.content)
        }
        const image = /^GET \/api\/photos\/(\d+)$/.exec(route)
        if (image) {
          const photo = db
            .prepare(
              `SELECT png FROM photos JOIN missions ON mission=id
            WHERE mission=? AND finished IS NULL AND (author=? OR assignee=?)`,
            )
            .get(image[1], user, user)
          check(photo, 'Вложение недоступно.', 404)
          res.setHeader('Content-Type', 'image/png')
          res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
          return res.end(photo.png)
        }
        switch (route) {
          case 'POST /api/document':
            changeDocument(db, user, body)
            break
          case 'POST /api/favorites':
            saveFavorites(db, user, body)
            break
          case 'POST /api/layout':
            updateGeometry(db, geometryFile, () => saveLayout(db, body))
            break
          case 'POST /api/photo':
            updatePhoto(db, user, body)
            break
          case 'GET /api/state':
            break
          case 'POST /api/missions':
            createMission(db, user, body, now, bot)
            break
          case 'POST /api/edit':
            editMission(db, user, body, now, bot)
            break
          case 'POST /api/change':
            changeMission(db, user, body)
            break
          case 'POST /api/places': {
            check(['home', 'work' + user].includes(body.slot))
            const update = () => {
              if (body.place === null) db.prepare('DELETE FROM places WHERE slot=?').run(body.slot)
              else
                db.prepare('INSERT OR REPLACE INTO places VALUES (?,?)').run(
                  body.slot,
                  JSON.stringify(place(body.place)),
                )
            }
            if (body.slot === 'home') updateGeometry(db, geometryFile, update)
            else update()
            break
          }
          case 'POST /api/notifications':
            check(bot, 'Нет такого действия.', 404)
            saveNotifications(db, user, body, now)
            break
          case 'POST /api/telegram': {
            check(bot && send, 'Нет такого действия.', 404)
            if (body.unlink) {
              db.prepare('UPDATE users SET telegram=NULL WHERE id=?').run(user)
              db.prepare('DELETE FROM sessions WHERE user=? AND token!=?').run(user, hash)
              break
            }
            const tg = telegramId(body.data, token)
            check(
              !db
                .prepare('SELECT id FROM users WHERE telegram IS NOT NULL AND id=? AND telegram!=?')
                .get(user, tg),
              'Сначала отвяжите другой Telegram.',
              409,
            )
            check(
              !db.prepare('SELECT id FROM users WHERE telegram=? AND id!=?').get(tg, user),
              'Этот Telegram уже привязан ко второму аккаунту.',
              409,
            )
            try {
              await send(tg, 'Telegram привязан к Sidequest. Настроить сообщения можно в профиле.')
            } catch {
              check(false, 'Нажмите «Старт» в чате с ботом и попробуйте снова.', 502)
            }
            check(sessionUser(hash) === user, 'Войдите снова.', 401)
            check(
              db
                .prepare(
                  'UPDATE OR IGNORE users SET telegram=? WHERE id=? AND (telegram IS NULL OR telegram=?)',
                )
                .run(tg, user, tg).changes,
              'Привязка Telegram изменилась.',
              409,
            )
            break
          }
          default:
            check(false, 'Нет такого действия.', 404)
        }
      }
      const users = db.prepare('SELECT id,name FROM users ORDER BY id').all()
      const connected = bot && !!db.prepare('SELECT telegram FROM users WHERE id=?').get(user).telegram
      const preferences = notifications(db, user)
      const places = Object.fromEntries(
        db
          .prepare('SELECT * FROM places')
          .all()
          .map((row) => [row.slot, JSON.parse(row.place)]),
      )
      const missions = listMissions(db).filter((m) => m.status !== 'cancelled')
      for (const m of missions) {
        if (m.together && m.author === user) m.reminder = m.authorReminder
        if (!bot || !preferences.reminders || !(m.together || m.assignee === user)) m.reminder = null
        delete m.authorReminder
        if (m.author !== user && m.assignee !== user) {
          if (m.photo || m.documents.length) m.assigneeLocked = true
          m.photo = false
          m.documents = []
        }
      }
      json({
        user,
        users,
        demo,
        connected,
        notifications: preferences,
        timeZone: process.env.TZ || 'Europe/Moscow',
        bot,
        places,
        favorites: favorites(db, user),
        layout: layout(db),
        missions: missions.slice(0, missions.filter((m) => !m.finished).length + 100),
        frequent: frequent(missions, user),
      })
    } catch (e) {
      res.statusCode = e.status || 500
      if (!e.status) console.error('Ошибка запроса', e.code || e.name)
      json({ error: e.status ? e.message : 'Ошибка сервера.' })
    }
  }
  return createServer((req, res) => {
    if (req.url.split('?', 1)[0] === '/mcp') return observe('mcp.request', () => handle(req, res), res)
    if (!req.url.startsWith('/api/')) return handle(req, res)
    const path = req.url.split('?', 1)[0]
    const operation =
      path === webhookPath
        ? 'telegram.webhook'
        : path === '/api/state'
          ? 'api.poll'
          : req.method === 'GET'
            ? 'api.read'
            : 'api.write'
    return observe(operation, () => handle(req, res), res)
  })
}
