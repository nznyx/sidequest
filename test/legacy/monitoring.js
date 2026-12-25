import { AsyncLocalStorage } from 'node:async_hooks'
import { randomBytes } from 'node:crypto'
import { dirname } from 'node:path'
import { createServer } from 'node:http'
import { readFileSync, renameSync, statfsSync, writeFileSync } from 'node:fs'

const context = new AsyncLocalStorage()
const buckets = [0.01, 0.1, 0.5, 1, 2, 5, 10, 30, 60, 120, 300, Infinity]
let monitor

function add(map, key, value = 1) {
  map.set(key, (map.get(key) || 0) + value)
}

function result(error) {
  if (error?.name === 'TimeoutError') return 'timeout'
  if (error?.name === 'SyntaxError') return 'invalid_json'
  const code = error?.status
  if (Number.isInteger(code) && code >= 400 && code < 600) return 'http_' + code
  return 'error'
}

const amount = (n) => Number.isFinite(n) && n >= 0

// The key's budget covers all clients. Never send another provider's credentials to OpenRouter.
function pollKey(server, state, { AI_BASE_URL, AI_API_KEY } = {}) {
  if (!AI_API_KEY || AI_BASE_URL?.replace(/\/+$/, '') !== 'https://openrouter.ai/api/v1') return
  async function refresh() {
    try {
      const response = await fetch('https://openrouter.ai/api/v1/key', {
        headers: { authorization: 'Bearer ' + AI_API_KEY },
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      })
      if (!response.ok) throw Error()
      const { data } = await response.json()
      if (!amount(data?.usage)) throw Error()
      const lines = ['sidequest_openrouter_key_up 1']
      for (const [period, n] of Object.entries({
        all: data.usage,
        day: data.usage_daily,
        week: data.usage_weekly,
        month: data.usage_monthly,
      })) {
        if (amount(n)) lines.push('sidequest_openrouter_key_usage_usd{period="' + period + '"} ' + n)
      }
      if (amount(data.limit)) {
        lines.push('sidequest_openrouter_key_limit_usd ' + data.limit)
        if (Number.isFinite(data.limit_remaining))
          lines.push('sidequest_openrouter_key_remaining_usd ' + data.limit_remaining)
      }
      state.keyMetrics = lines
    } catch {
      state.keyMetrics = ['sidequest_openrouter_key_up 0']
    }
  }
  void refresh()
  const timer = setInterval(refresh, 300_000).unref()
  server.once('close', () => clearInterval(timer))
}

// Only provider metadata, never prompt, response body, headers, IDs or URLs.
export function modelResponse(data, openRouter) {
  const span = context.getStore()
  if (span?.name !== 'ai.chat') return
  const model = data?.model
  if (
    typeof model === 'string' &&
    /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/.test(model) &&
    !/^(sk-|gh[pousr]_|github_pat_|\d+:)/i.test(model)
  ) {
    const models = span.monitor.models
    span.model = models.has(model) || models.size < 32 ? model : 'other'
    models.add(span.model)
  }
  const u = data?.usage
  if (openRouter && amount(u?.cost)) span.cost = u.cost
  const input = u?.prompt_tokens_details ?? u?.input_tokens_details
  const output = u?.completion_tokens_details ?? u?.output_tokens_details
  const counts = {
    input: u?.prompt_tokens ?? u?.input_tokens,
    output: u?.completion_tokens ?? u?.output_tokens,
    cache_read: input?.cached_tokens,
    cache_write: input?.cache_write_tokens,
    reasoning: output?.reasoning_tokens,
    audio_input: input?.audio_tokens,
    audio_output: output?.audio_tokens,
  }
  for (const [kind, n] of Object.entries(counts)) {
    if (Number.isSafeInteger(n) && n >= 0) span.tokens[kind] = n
  }
}

function record(span, seconds) {
  const { calls, ai, duration, file } = span.monitor
  const operation = 'operation="' + span.name + '"'
  const labels = operation + ',result="' + span.result + '"'
  add(
    span.name === 'ai.chat' ? ai : calls,
    'sidequest_calls_total{' + labels + (span.name === 'ai.chat' ? ',model="' + span.model + '"' : '') + '}',
  )
  const key = span.name === 'ai.chat' ? operation + ',model="' + span.model + '"' : operation
  const metric = 'sidequest_duration_seconds'
  for (const b of buckets) {
    add(
      duration,
      metric + '_bucket{' + key + ',le="' + (b === Infinity ? '+Inf' : b) + '"}',
      Number(seconds <= b),
    )
  }
  add(duration, metric + '_sum{' + key + '}', seconds)
  add(duration, metric + '_count{' + key + '}')
  if (span.name !== 'ai.chat') return
  if (span.cost !== undefined)
    add(ai, 'sidequest_openrouter_cost_usd_total{model="' + span.model + '"}', span.cost)
  for (const [kind, n] of Object.entries(span.tokens))
    add(ai, 'sidequest_ai_tokens_total{model="' + span.model + '",kind="' + kind + '"}', n)
  if (span.tokens.input == null || span.tokens.output == null)
    add(ai, 'sidequest_ai_missing_usage_total{model="' + span.model + '"}')
  // Rare calls on a family server. Preserve even a first call between two scrapes.
  if (file) {
    writeFileSync(file + '.tmp', JSON.stringify([...ai]), { mode: 0o600 })
    renameSync(file + '.tmp', file)
  }
}

function attributes(values) {
  return Object.entries(values).map(([key, v]) => ({
    key,
    value:
      key === 'cost_usd'
        ? { doubleValue: v }
        : typeof v === 'number'
          ? { intValue: String(v) }
          : { stringValue: v },
  }))
}

// OTLP/HTTP JSON. Send a completed trace in one bounded, best-effort request.
async function exportTrace({ monitor, spans }) {
  if (monitor.inFlight >= 8) return monitor.dropped++
  monitor.inFlight++
  try {
    const response = await fetch(monitor.endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(2000),
      body: JSON.stringify({
        resourceSpans: [
          {
            resource: { attributes: attributes({ 'service.name': 'sidequest' }) },
            scopeSpans: [{ scope: { name: 'sidequest' }, spans }],
          },
        ],
      }),
    })
    const body = await response.text()
    if (!response.ok || (body && Number(JSON.parse(body).partialSuccess?.rejectedSpans) > 0))
      monitor.dropped++
  } catch {
    monitor.dropped++
  } finally {
    monitor.inFlight--
  }
}

export async function observe(name, run, res) {
  if (!monitor) return run()
  const parent = context.getStore()
  const span = {
    monitor,
    name,
    model: 'unknown',
    tokens: {},
    result: 'ok',
    traceId: parent?.traceId ?? randomBytes(16).toString('hex'),
    spanId: randomBytes(8).toString('hex'),
    spans: parent?.spans ?? [],
  }
  if (res && name !== 'api.poll' && monitor.endpoint) res.setHeader('X-Trace-Id', span.traceId)
  const start = BigInt(Date.now()) * 1000000n
  const clock = process.hrtime.bigint()
  try {
    const value = await context.run(span, run)
    if (res?.statusCode >= 400) span.result = result({ status: res.statusCode })
    return value
  } catch (e) {
    span.result = result(e)
    throw e
  } finally {
    const elapsed = process.hrtime.bigint() - clock
    try {
      record(span, Number(elapsed) / 1e9)
      if (span.monitor.endpoint && name !== 'api.poll' && ![401, 403, 404].includes(res?.statusCode)) {
        span.spans.push({
          traceId: span.traceId,
          spanId: span.spanId,
          parentSpanId: parent?.spanId,
          name,
          kind: res ? 2 : name === 'missions.apply' ? 1 : 3,
          startTimeUnixNano: String(start),
          endTimeUnixNano: String(start + elapsed),
          status: { code: span.result === 'ok' ? 1 : 2 },
          attributes: attributes(
            name === 'ai.chat'
              ? {
                  result: span.result,
                  'gen_ai.response.model': span.model,
                  ...span.tokens,
                  ...(span.cost !== undefined && { cost_usd: span.cost }),
                }
              : { result: span.result },
          ),
        })
        if (!parent) void exportTrace(span)
      }
    } catch {
      span.monitor.errors++
    }
  }
}

export function startMonitoring({ port, host, file, endpoint, provider }) {
  let ai = new Map()
  let errors = 0
  if (file) {
    try {
      ai = new Map(JSON.parse(readFileSync(file, 'utf8')))
    } catch (e) {
      if (e.code !== 'ENOENT') errors++
    }
  }
  const models = new Set([...ai.keys()].map((key) => key.match(/model="([^"]+)"/)?.[1]))
  const state = {
    ai,
    models,
    file,
    endpoint,
    calls: new Map(),
    duration: new Map(),
    errors,
    keyMetrics: [],
    dropped: 0,
    inFlight: 0,
  }
  monitor = state
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/metrics') {
      res.writeHead(404).end()
      return
    }
    const lines = [
      '# TYPE sidequest_calls_total counter',
      '# TYPE sidequest_ai_tokens_total counter',
      '# TYPE sidequest_ai_missing_usage_total counter',
      '# TYPE sidequest_openrouter_cost_usd_total counter',
      '# TYPE sidequest_openrouter_key_usage_usd gauge',
      '# TYPE sidequest_openrouter_key_limit_usd gauge',
      '# TYPE sidequest_openrouter_key_remaining_usd gauge',
      '# TYPE sidequest_openrouter_key_up gauge',
      ...state.keyMetrics,
      '# TYPE sidequest_duration_seconds histogram',
      'sidequest_trace_dropped_total ' + state.dropped,
      'sidequest_monitor_errors_total ' + state.errors,
      'sidequest_process_resident_bytes ' + process.memoryUsage().rss,
      'sidequest_process_start_time_seconds ' + Math.floor(Date.now() / 1000 - process.uptime()),
    ]
    if (file) {
      try {
        const { bsize, bavail } = statfsSync(dirname(file))
        lines.push('sidequest_data_available_bytes ' + bsize * bavail)
      } catch {
        state.errors++
      }
    }
    for (const series of [ai, state.calls, state.duration])
      for (const [key, count] of series) lines.push(key + ' ' + count)
    res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' })
    res.end(lines.join('\n') + '\n')
  })
  server.on('close', () => {
    if (monitor === state) monitor = undefined
  })
  server.on('error', () => console.error('Не удалось открыть порт метрик'))
  server.once('listening', () => pollKey(server, state, provider))
  return server.listen(port, host)
}
