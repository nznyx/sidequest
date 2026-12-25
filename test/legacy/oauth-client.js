import https from 'node:https'
import { BlockList, isIP } from 'node:net'
import { Resolver } from 'node:dns/promises'
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto'

export const secret = () => randomBytes(32).toString('base64url')
export const hash = (s) => createHash('sha256').update(s).digest('base64url')
export const methods = ['none', 'client_secret_basic', 'client_secret_post']
export const scope = 'missions:create'
export function requireOAuth(condition, error = 'invalid_request', status = 400) {
  if (!condition) throw Object.assign(Error(error), { oauth: error, status })
}

export const loopback = (host) => ['localhost', '127.0.0.1', '[::1]'].includes(host)
function validateRedirect(value) {
  const u = typeof value === 'string' && URL.parse(value)
  return (
    u &&
    value.length <= 2048 &&
    !/[\s\\#]/.test(value) &&
    !u.username &&
    !u.password &&
    (u.protocol === 'https:' || (u.protocol === 'http:' && loopback(u.hostname))) &&
    !['code', 'state', 'iss', 'error'].some((k) => u.searchParams.has(k))
  )
}

function metadata(body, document = false) {
  const {
    client_name,
    redirect_uris,
    grant_types = ['authorization_code'],
    response_types = ['code'],
    token_endpoint_auth_method = document ? 'none' : 'client_secret_basic',
  } = body
  requireOAuth(
    Array.isArray(redirect_uris) &&
      redirect_uris.length > 0 &&
      redirect_uris.length <= 16 &&
      redirect_uris.every(validateRedirect),
    'invalid_redirect_uri',
  )
  requireOAuth(
    ((!document && client_name === undefined) ||
      (typeof client_name === 'string' &&
        client_name.trim() &&
        client_name.length <= 100 &&
        !/[\p{Cc}\p{Cf}]/u.test(client_name))) &&
      Array.isArray(grant_types) &&
      grant_types.includes('authorization_code') &&
      grant_types.every((g) => ['authorization_code', 'refresh_token'].includes(g)) &&
      Array.isArray(response_types) &&
      response_types.length === 1 &&
      response_types[0] === 'code' &&
      methods.includes(token_endpoint_auth_method) &&
      (!document || token_endpoint_auth_method === 'none'),
    'invalid_client_metadata',
  )
  return {
    client_name: client_name ?? 'MCP client',
    redirect_uris,
    grant_types,
    response_types,
    token_endpoint_auth_method,
  }
}

export function register(db, body) {
  const client = metadata(body)
  const id = secret()
  const key = client.token_endpoint_auth_method === 'none' ? null : secret()
  db.prepare('INSERT INTO oauth_clients VALUES(?,?,?,?)').run(
    id,
    JSON.stringify(client),
    key && hash(key),
    Date.now(),
  )
  return {
    ...client,
    client_id: id,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    ...(key && { client_secret: key, client_secret_expires_at: 0 }),
  }
}

// CIMD is the only outbound request. Pin a public IPv4 address before opening
// TLS, keep the original hostname for certificate checks, never follow redirects.
const reserved = new BlockList()
for (const range of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
]) {
  const [addr, bits] = range.split('/')
  reserved.addSubnet(addr, Number(bits))
}
async function documentFor(id) {
  const u = URL.parse(id)
  requireOAuth(
    u?.protocol === 'https:' &&
      u.href === id &&
      u.pathname !== '/' &&
      !u.username &&
      !u.password &&
      !u.port &&
      !id.includes('#') &&
      !isIP(u.hostname) &&
      u.hostname.includes('.') &&
      id.length <= 2048,
    'invalid_client',
  )
  try {
    const [address] = await new Resolver({ timeout: 2000, tries: 1 }).resolve4(u.hostname)
    requireOAuth(address && !reserved.check(address), 'invalid_client')
    const data = await new Promise((resolve, reject) => {
      https
        .get(
          u,
          {
            agent: false,
            family: 4,
            lookup: (_, opts, done) => done(null, address, 4),
            headers: { Accept: 'application/json' },
            signal: AbortSignal.timeout(4000),
          },
          (res) => {
            if (res.statusCode !== 200 || !/^application\/json\b/i.test(res.headers['content-type'] || '')) {
              res.destroy()
              return reject(Error())
            }
            let text = ''
            res.setEncoding('utf8')
            res.on('data', (chunk) => {
              text += chunk
              if (text.length > 32768) res.destroy(Error())
            })
            res.on('error', reject)
            res.on('end', () => resolve(text))
          },
        )
        .on('error', reject)
    })
    const body = JSON.parse(data)
    requireOAuth(body.client_id === id, 'invalid_client')
    return metadata(body, true)
  } catch {
    requireOAuth(false, 'invalid_client')
  }
}

export async function resolveClient(db, id) {
  requireOAuth(typeof id === 'string' && id.length > 0, 'invalid_client')
  if (id.startsWith('https://')) return documentFor(id)
  const row = db.prepare('SELECT metadata FROM oauth_clients WHERE id=?').get(id)
  requireOAuth(row, 'invalid_client')
  return JSON.parse(row.metadata)
}

export function authenticate(db, headers, form) {
  let { client_id: id, client_secret: key } = form
  let method = key === undefined ? 'none' : 'client_secret_post'
  if (headers.authorization) {
    requireOAuth(
      key === undefined && /^Basic [A-Za-z0-9+/]+=*$/i.test(headers.authorization),
      'invalid_client',
      401,
    )
    const pair = Buffer.from(headers.authorization.slice(6), 'base64').toString('utf8').split(':')
    requireOAuth(pair.length === 2 && (!id || id === pair[0]), 'invalid_client', 401)
    ;[id, key] = pair
    method = 'client_secret_basic'
  }
  requireOAuth(id, 'invalid_client', 401)
  // URL clients are public. Codes and tokens are bound to their exact URL.
  if (id.startsWith('https://') && method === 'none') return id
  const row = db.prepare('SELECT * FROM oauth_clients WHERE id=?').get(id)
  requireOAuth(
    row &&
      JSON.parse(row.metadata).token_endpoint_auth_method === method &&
      (method === 'none' || timingSafeEqual(Buffer.from(row.secret), Buffer.from(hash(key)))),
    'invalid_client',
    401,
  )
  return id
}
