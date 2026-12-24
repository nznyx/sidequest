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
        cost: 0,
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
  assert.match(output, /sidequest_openrouter_cost_usd_total{model="demo\/backup:free"} 0\n/)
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
          cost: 0.000123,
          cost_details: { upstream_inference_cost: 5 },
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
  assert.match(text, /sidequest_openrouter_cost_usd_total{model="demo\/b"} 0\.000123\n/)
  assert.doesNotMatch(text, /sidequest_openrouter_cost_usd_total{model="demo\/a"}/)
  assert.match(text, /model="demo\/b",kind="input"} 71\n/)
  assert.match(text, /result="invalid_json",model="demo\/b"} 1/)
  assert.match(text, /sidequest_ai_missing_usage_total{model="demo\/a"} 1/)
  assert.match(text, /result="http_429",model="unknown"} 1/)
  assert.match(text, /result="timeout",model="unknown"} 1/)
  assert.doesNotMatch(text, /private text|demo\/first|demo\/backup/)
})

test('OpenRouter budget is independent of model calls and hides missing or stale amounts', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const data = {
    label: 'private-label',
    usage: 0.2468,
    usage_daily: 0,
    usage_weekly: 0.01,
    usage_monthly: 0.1,
    byok_usage: 4,
    limit: 1,
    limit_remaining: 0.7532,
  }
  const api = t.mock.method(globalThis, 'fetch', async () => Response.json({ data }))
  const base = await listen(t, startMonitoring({ host, port: 0, provider: config }))
  const scrape = async () => (await localFetch(base + '/metrics')).text()
  const first = await scrape()
  assert.equal(api.mock.calls.length, 1)
  const [url, options] = api.mock.calls[0].arguments
  assert.equal(url, 'https://openrouter.ai/api/v1/key')
  assert.equal(options.headers.authorization, 'Bearer ' + config.AI_API_KEY)
  assert.equal(options.redirect, 'error')
  assert.ok(options.signal)
  assert.match(first, /sidequest_openrouter_key_up 1\n/)
  assert.match(first, /sidequest_openrouter_key_usage_usd{period="all"} 0\.2468\n/)
  assert.match(first, /sidequest_openrouter_key_usage_usd{period="day"} 0\n/)
  assert.match(first, /sidequest_openrouter_key_usage_usd{period="week"} 0\.01\n/)
  assert.match(first, /sidequest_openrouter_key_usage_usd{period="month"} 0\.1\n/)
  assert.match(first, /sidequest_openrouter_key_remaining_usd 0\.7532\n/)
  assert.doesNotMatch(first, /private-label|test-secret|byok|model=/)
  data.limit = null
  t.mock.timers.tick(300_000)
  const unlimited = await scrape()
  assert.doesNotMatch(unlimited, /^sidequest_openrouter_key_(limit|remaining)_usd /m)
  api.mock.mockImplementationOnce(async () => new Response('private-error', { status: 429 }))
  t.mock.timers.tick(300_000)
  const failed = await scrape()
  assert.match(failed, /sidequest_openrouter_key_up 0\n/)
  assert.doesNotMatch(failed, /private-error|^sidequest_openrouter_key_usage_usd/m)
  t.mock.timers.tick(300_000)
  assert.match(await scrape(), /sidequest_openrouter_key_up 1\n/)
  assert.equal(api.mock.calls.length, 4)
})

test('Other providers never send their key to OpenRouter or contribute to its charges', async (t) => {
  const provider = { ...config, AI_MODEL: 'other', AI_BASE_URL: 'https://openrouter.ai.example.org/api/v1' }
  const api = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      model: 'other',
      usage: { cost: 5, prompt_tokens: 100 },
      choices: [{ message: { content: '{}' } }],
    }),
  )
  const base = await listen(t, startMonitoring({ host, port: 0, provider }))
  await chatParser(provider)([], Date.now(), {})
  assert.equal(api.mock.calls.length, 1)
  assert.equal(api.mock.calls[0].arguments[0], provider.AI_BASE_URL + '/chat/completions')
  const output = await (await localFetch(base + '/metrics')).text()
  assert.doesNotMatch(output, /^sidequest_openrouter_/m)
  assert.match(output, /sidequest_ai_tokens_total{model="other",kind="input"} 100/)
})
