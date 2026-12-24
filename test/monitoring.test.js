import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from '../server/app.js'
import { chatParser } from '../server/chat.js'
import { openDB } from '../server/db.js'
import { startMonitoring } from '../server/monitoring.js'
import { messenger, webhookPath, webhookSecret } from '../server/telegram.js'

const host = '127.0.0.1'
const localFetch = globalThis.fetch
const config = {
  AI_BASE_URL: 'https://openrouter.ai/api/v1',
  AI_MODEL: 'demo/first:free,demo/backup:free',
  AI_API_KEY: 'test-secret',
}
const parse = chatParser(config)
async function listen(t, server) {
  await once(server, 'listening')
  t.after(() => server.close())
  return 'http://' + host + ':' + server.address().port
}

test('One trace per webhook, one model charge per update, no user data in telemetry', async (t) => {
  const traces = []
  const endpoint = 'http://tempo:4318/v1/traces'
  const metrics = await listen(t, startMonitoring({ port: 0, host, endpoint }))
  const db = openDB(':memory:')
  t.after(() => db.close())
  db.exec(
    "INSERT INTO users(login,name,password,telegram) VALUES ('a','Саша','',771234567890),('b','Алёна','',88234)",
  )
  const token = 'test:local'
  const publicUrl = 'https://missions.example.org'
  const base = await listen(
    t,
    app(db, {
      token,
      publicUrl,
      send: messenger(token, publicUrl),
      parseChat: parse,
    }).listen(0, host),
  )
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (url === endpoint) {
      traces.push(JSON.parse(opts.body).resourceSpans[0].scopeSpans[0].spans)
      return Response.json({})
    }
    if (url.startsWith('https://api.telegram.org/'))
      return Response.json({ ok: true, result: { message_id: 123 } })
    if (url.startsWith('https://photon.')) return Response.json({ features: [] })
    return Response.json({
      model: 'demo/backup:free',
      usage: {
        prompt_tokens: 110,
        completion_tokens: 30,
        total_tokens: 140,
        prompt_tokens_details: { cached_tokens: 45, cache_write_tokens: 5 },
        completion_tokens_details: { reasoning_tokens: 20 },
      },
      choices: [
        {
          message: {
            content: JSON.stringify({
              missions: [
                { title: 'Купить хлеб', who: 'self', type: 'shopping', search: { name: 'Булочная' } },
              ],
            }),
          },
        },
      ],
    })
  })
  const post = () =>
    localFetch(base + webhookPath, {
      method: 'POST',
      headers: {
        'X-Telegram-Bot-Api-Secret-Token': webhookSecret(token, publicUrl),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        update_id: 928749876543,
        message: {
          chat: { type: 'private', id: 771234567890 },
          from: { id: 771234567890 },
          text: 'Купить хлеб в Булочная',
        },
      }),
    })
  const first = await post()
  assert.equal(first.status, 200)
  assert.equal((await post()).status, 200)
  assert.equal((await localFetch(base + '/metrics')).status, 404)
  const output = await (await localFetch(metrics + '/metrics')).text()
  for (const [kind, n] of Object.entries({
    input: 110,
    output: 30,
    cache_read: 45,
    cache_write: 5,
    reasoning: 20,
  }))
    assert.ok(
      output.includes('sidequest_ai_tokens_total{model="demo/backup:free",kind="' + kind + '"} ' + n + '\n'),
    )
  assert.equal(traces.length, 2)
  const trace = traces[0]
  assert.deepEqual(
    trace.map((s) => s.name),
    ['ai.chat', 'photon.search', 'missions.apply', 'telegram.send', 'telegram.webhook'],
  )
  assert.ok(trace.every((s) => s.traceId === first.headers.get('x-trace-id')))
  assert.ok(trace.slice(0, -1).every((s) => s.parentSpanId === trace.at(-1).spanId))
  assert.doesNotMatch(
    output + JSON.stringify(traces),
    /Саша|Алёна|771234567890|928749876543|Булочная|хлеб|test-secret|test:local|demo\/first|https:/,
  )
})

test('AI usage survives invalid output and restart. Missing usage, rejected requests and timeouts are distinct', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sidequest-metrics-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const options = { host, port: 0, file: join(dir, 'stats.json') }
  const server = startMonitoring(options)
  await listen(t, server)
  const responses = [
    () =>
      Response.json({
        model: 'demo/b',
        usage: {
          input_tokens: 71,
          output_tokens: 8,
          input_tokens_details: { cached_tokens: 9 },
          output_tokens_details: { reasoning_tokens: 2 },
        },
        choices: [{ message: { content: 'bad' } }],
      }),
    () => Response.json({ model: 'demo/a', choices: [{ message: { content: '{}' } }] }),
    () => new Response('', { status: 429 }),
    () => {
      throw new DOMException('private text', 'TimeoutError')
    },
  ]
  t.mock.method(globalThis, 'fetch', async () => responses.shift()())
  await assert.rejects(parse([], Date.now(), {}), SyntaxError)
  await parse([], Date.now(), {})
  await assert.rejects(parse([], Date.now(), {}), { status: 429 })
  await assert.rejects(parse([], Date.now(), {}), { name: 'TimeoutError' })
  await new Promise((resolve) => server.close(resolve))
  const base = await listen(t, startMonitoring(options))
  const text = await (await localFetch(base + '/metrics')).text()
  assert.match(text, /model="demo\/b",kind="input"} 71\n/)
  assert.match(text, /result="invalid_json",model="demo\/b"} 1/)
  assert.match(text, /sidequest_ai_missing_usage_total{model="demo\/a"} 1/)
  assert.match(text, /result="http_429",model="unknown"} 1/)
  assert.match(text, /result="timeout",model="unknown"} 1/)
  assert.doesNotMatch(text, /private text|demo\/first|demo\/backup/)
})
