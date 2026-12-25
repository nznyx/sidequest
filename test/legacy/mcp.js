import { createHash } from 'node:crypto'
import { createMission, transaction } from './missions.js'
import { categories, check } from '../../server/validation.ts'

const modern = '2026-07-28'
const legacy = ['2025-11-25', '2025-06-18', '2025-03-26']
const supported = [modern, ...legacy]
const info = { name: 'sidequest', version: '1.0.0' }
const capabilities = { tools: {} }
const text = (maxLength) => ({ type: 'string', minLength: 1, maxLength })
const object = (required, properties) => ({
  type: 'object',
  additionalProperties: false,
  required,
  properties,
})
const tool = {
  name: 'create_mission',
  title: 'Создать миссию',
  description:
    'Create one active Sidequest mission as the connected person. Ask who should do it if unclear. Set who to self, partner or together. Reuse requestId only for retries of the same creation.',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  inputSchema: object(['title', 'who'], {
    title: text(90),
    who: { type: 'string', enum: ['self', 'partner', 'together'] },
    type: { type: 'string', enum: categories, default: 'other' },
    note: { type: 'string', maxLength: 800 },
    warmth: { type: 'integer', minimum: 1, maximum: 3 },
    due: { type: 'string', format: 'date-time', description: 'Future date and time with a UTC offset or Z.' },
    lead: {
      type: 'integer',
      enum: [5, 10, 15, 30, 60, 120, 1440],
      description: 'Telegram reminder in minutes before due. Requires a deadline and Telegram.',
    },
    items: {
      type: 'array',
      maxItems: 60,
      items: object(['name'], { name: text(120), optional: { type: 'boolean' } }),
    },
    location: {
      type: 'string',
      enum: ['home', 'my_work', 'partner_work'],
      description: 'Saved location. Omit if unknown. Cannot combine with place.',
    },
    place: object(['name', 'lat', 'lng'], {
      name: text(180),
      lat: { type: 'number', minimum: -85.05113, maximum: 85.05113 },
      lng: { type: 'number', minimum: -180, maximum: 180 },
      address: text(300),
    }),
    requestId: { ...text(120), description: 'Unique idempotency key for this creation.' },
  }),
}
const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
function fields(value, schema) {
  check(
    record(value) &&
      Object.keys(value).every((k) => Object.hasOwn(schema.properties, k)) &&
      schema.required.every((k) => Object.hasOwn(value, k)),
  )
  for (const [key, v] of Object.entries(value)) {
    const p = schema.properties[key]
    check(
      p.type === 'integer'
        ? Number.isSafeInteger(v)
        : p.type === 'array'
          ? Array.isArray(v)
          : typeof v === p.type && v !== null,
    )
    if (p.enum) check(p.enum.includes(v))
    if (p.type === 'string')
      check(v.trim().length >= (p.minLength ?? 0) && (!p.maxLength || v.length <= p.maxLength))
    if (p.type === 'object') fields(v, p)
    if (p.type === 'array') {
      check(v.length <= p.maxItems)
      for (const item of v) fields(item, p.items)
    }
  }
}

function create(db, { user, client }, args, bot) {
  fields(args, tool.inputSchema)
  const { requestId, who, location, place, title, note, type = 'other', items, warmth, due, lead } = args
  check(!location || !place, 'Выберите одно место.')
  check(!lead || (bot && due), 'Для напоминания нужны Telegram и срок.')
  if (due) {
    check(
      /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(:[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(due) &&
        new Date(Date.parse(due.slice(0, 10)) || 0).toISOString().slice(0, 10) === due.slice(0, 10),
      'Укажите дату и время с часовым поясом.',
    )
  }
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify([
        who,
        location,
        place && [place.name, place.lat, place.lng, place.address],
        title,
        note,
        type,
        items?.map((item) => [item.name, item.optional]),
        warmth,
        due,
        lead,
      ]),
    )
    .digest('hex')
  return transaction(db, () => {
    if (requestId) {
      const old = db
        .prepare('SELECT * FROM mcp_requests WHERE user=? AND client=? AND key=?')
        .get(user, client, requestId)
      if (old) {
        check(old.fingerprint === fingerprint, 'Этот requestId уже использован для другой миссии.')
        return old.mission
      }
    }
    const partner = db.prepare('SELECT id FROM users WHERE id<>?').get(user)?.id
    const slot = { home: 'home', my_work: 'work' + user, partner_work: 'work' + partner }[location]
    const saved = location && db.prepare('SELECT place FROM places WHERE slot=?').get(slot)
    check(!location || saved, 'Место не настроено.')
    const id = createMission(
      db,
      user,
      {
        title,
        note,
        type,
        items,
        warmth,
        lead,
        due: due ? Date.parse(due) : null,
        assignee: who === 'self' ? user : partner,
        together: who === 'together',
        place: saved ? JSON.parse(saved.place) : place,
      },
      Date.now(),
      bot,
    )
    if (requestId)
      db.prepare('INSERT INTO mcp_requests VALUES(?,?,?,?,?)').run(user, client, requestId, fingerprint, id)
    return id
  })
}

export function rpc(db, bot, grant, headers, body, res, json) {
  const { id, method, params } = body
  const error = (code, message, status = 400, data) => {
    res.statusCode = status
    return json({
      jsonrpc: '2.0',
      id: typeof id === 'string' || Number.isSafeInteger(id) ? id : null,
      error: { code, message, data },
    })
  }
  if (
    body.jsonrpc !== '2.0' ||
    typeof method !== 'string' ||
    (params !== undefined && !record(params)) ||
    (id !== undefined && typeof id !== 'string' && !Number.isSafeInteger(id))
  )
    return error(-32600, 'Invalid request')
  const meta = params?._meta
  const version = headers['mcp-protocol-version']
  const declared = meta?.['io.modelcontextprotocol/protocolVersion']
  const current = version === modern || declared !== undefined || method === 'server/discover'
  if (
    current &&
    (!version ||
      declared !== version ||
      headers['mcp-method'] !== method ||
      ((method === 'tools/call' || headers['mcp-name'] !== undefined) &&
        headers['mcp-name'] !== params?.name))
  )
    return error(-32020, 'Header mismatch')
  if (version && !supported.includes(version))
    return error(-32022, 'Unsupported protocol version', 400, { supported, requested: version })
  if (
    current &&
    (version !== modern ||
      !record(meta?.['io.modelcontextprotocol/clientInfo']) ||
      !record(meta?.['io.modelcontextprotocol/clientCapabilities']))
  )
    return error(-32602, 'Invalid metadata')
  if (id === undefined) {
    if (!method.startsWith('notifications/')) return error(-32600, 'Missing request id')
    res.writeHead(202)
    return res.end()
  }
  const result = (value) =>
    json({ jsonrpc: '2.0', id, result: current ? { resultType: 'complete', ...value } : value })
  if (method === 'server/discover')
    return result({
      cacheScope: 'private',
      ttlMs: 300000,
      supportedVersions: supported,
      capabilities,
      _meta: { 'io.modelcontextprotocol/serverInfo': info },
    })
  if (!current && method === 'initialize')
    return result({
      protocolVersion: legacy.includes(params?.protocolVersion) ? params.protocolVersion : legacy[0],
      capabilities,
      serverInfo: info,
    })
  if (method === 'ping') return result({})
  if (method === 'tools/list')
    return result({ tools: [tool], ...(current ? { cacheScope: 'private', ttlMs: 300000 } : {}) })
  if (method !== 'tools/call') return error(-32601, 'Method not found', current ? 404 : 200)
  if (params?.name !== tool.name) return error(-32602, 'Unknown tool', 200)
  try {
    const mission = create(db, grant, params.arguments, bot)
    const url = new URL('/?mission=' + mission, grant.resource).href
    return result({
      content: [{ type: 'text', text: 'Миссия создана. ' + url }],
      structuredContent: { id: mission, url },
      isError: false,
    })
  } catch (e) {
    if (!e.status) throw e
    return result({ content: [{ type: 'text', text: e.message }], isError: true })
  }
}
