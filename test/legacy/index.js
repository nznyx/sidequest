import { join, dirname } from 'node:path'
import { restoreGeometry } from './geometry-file.js'
import { openDB } from './db.js'
import { app } from './app.js'
import { botToken, messenger, notify } from './telegram.js'
import { startMonitoring } from './monitoring.js'
import { seed } from './demo.js'

const demo = process.argv.includes('--demo')
const local = demo || process.argv.includes('--local')
const host = local ? '127.0.0.1' : process.env.HOST || '127.0.0.1'
const port = Number(process.env.PORT || (demo ? 4173 : 3000))
const publicUrl = !local && process.env.PUBLIC_URL
const token = !local && botToken(process.env)
if (publicUrl || token) {
  if (!publicUrl) throw Error('Для бота нужен PUBLIC_URL с HTTPS.')
  const url = new URL(publicUrl)
  if (url.protocol !== 'https:' || url.pathname !== '/') throw Error('Укажите HTTPS-адрес в PUBLIC_URL.')
}
const db = openDB(demo ? ':memory:' : undefined)
const data = demo ? 'data/demo' : dirname(process.env.DB_FILE || 'data/sidequest.sqlite')
const geometryFile = join(process.env.GEOMETRY_DIR || join(data, 'geometry'), 'home.json')
if (demo) {
  seed(db)
  restoreGeometry(db, geometryFile)
}
if (!local && process.env.METRICS_PORT) {
  startMonitoring({
    host,
    port: Number(process.env.METRICS_PORT),
    file: join(data, 'ai-counters.json'),
    endpoint: process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT,
    provider: process.env,
  })
}
const send = token && messenger(token, publicUrl)
if (send) {
  const zone = process.env.TZ || 'Europe/Moscow'
  Intl.DateTimeFormat('ru', { timeZone: zone })
  async function tick() {
    try {
      await notify(db, send, Date.now(), zone)
    } catch (error) {
      console.error('Ошибка проверки уведомлений', error.code || error.name)
    } finally {
      setTimeout(tick, 15000).unref()
    }
  }
  tick()
}
const server = app(db, { demo, token, publicUrl, send, geometryFile }).listen(port, host, () => {
  console.log(
    'Sidequest' + (demo ? ' demo' : local ? ' local' : '') + ' http://' + host + ':' + server.address().port,
  )
})

process.on('SIGTERM', () =>
  server.close(() => {
    db.close()
    process.exit(0)
  }),
)
