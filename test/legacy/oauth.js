import { transaction } from './missions.js'
import { rpc } from './mcp.js'
import {
  hash,
  secret,
  methods,
  scope,
  register,
  resolveClient,
  authenticate,
  loopback,
  requireOAuth as valid,
} from './oauth-client.js'

const lifetime = 900
const day = 86400000
const routes = new Set([
  '/mcp',
  '/.well-known/oauth-protected-resource/mcp',
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-authorization-server',
  '/oauth/register',
  '/oauth/authorize',
  '/oauth/token',
  '/oauth/revoke',
  '/oauth/access',
])
const scopes = [scope, 'offline_access']
function parseParams(params) {
  const values = Object.fromEntries(params)
  valid(Object.keys(values).length === params.size)
  return values
}
async function form(req) {
  valid(
    req.headers['content-type']?.split(';')[0].trim().toLowerCase() === 'application/x-www-form-urlencoded',
  )
  let text = ''
  req.setEncoding('utf8')
  for await (const chunk of req) {
    text += chunk
    valid(text.length <= 16384)
  }
  return parseParams(new URLSearchParams(text))
}
function selectedScopes(value = scope) {
  const selected = new Set(value.split(' ').filter(Boolean))
  valid(selected.has(scope) && [...selected].every((s) => scopes.includes(s)), 'invalid_scope')
  return [...selected].join(' ')
}

function init(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS oauth_clients(id TEXT PRIMARY KEY,metadata TEXT NOT NULL,secret TEXT,created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS oauth_grants(
      code TEXT PRIMARY KEY,client TEXT NOT NULL,user INTEGER NOT NULL REFERENCES users,resource TEXT NOT NULL,
      redirect TEXT NOT NULL,challenge TEXT NOT NULL,scope TEXT NOT NULL,renewable INTEGER NOT NULL,
      expires INTEGER NOT NULL,access TEXT UNIQUE,access_expires INTEGER
    );
    CREATE TABLE IF NOT EXISTS oauth_refresh(
      token TEXT PRIMARY KEY,grant_id TEXT NOT NULL REFERENCES oauth_grants(code) ON DELETE CASCADE,used INTEGER NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS oauth_reset AFTER UPDATE OF password ON users BEGIN
      DELETE FROM oauth_grants WHERE user=OLD.id;
    END;
    CREATE TABLE IF NOT EXISTS mcp_requests(
      user INTEGER NOT NULL REFERENCES users,client TEXT NOT NULL,key TEXT NOT NULL,
      fingerprint TEXT NOT NULL,mission INTEGER NOT NULL REFERENCES missions ON DELETE CASCADE,
      PRIMARY KEY(user,client,key)
    );
  `)
}

function exchange(db, client, resource, data) {
  const now = Date.now()
  const refresh = data.grant_type === 'refresh_token'
  valid(refresh || data.grant_type === 'authorization_code', 'unsupported_grant_type')
  const token = refresh ? data.refresh_token : data.code
  valid(token, 'invalid_grant')
  const digest = hash(token)
  return transaction(db, () => {
    const row = refresh
      ? db
          .prepare(
            'SELECT g.*,r.used FROM oauth_refresh r JOIN oauth_grants g ON g.code=r.grant_id WHERE r.token=?',
          )
          .get(digest)
      : db.prepare('SELECT * FROM oauth_grants WHERE code=?').get(digest)
    valid(row && row.client === client && row.resource === resource && row.expires > now, 'invalid_grant')
    if (!refresh) {
      valid(
        row.redirect === data.redirect_uri &&
          /^[A-Za-z0-9._~-]{43,128}$/.test(data.code_verifier ?? '') &&
          hash(data.code_verifier) === row.challenge,
        'invalid_grant',
      )
    }
    if (refresh ? row.used : row.access) {
      // Commit family revocation even though the replay will receive invalid_grant.
      db.prepare('DELETE FROM oauth_grants WHERE code=?').run(row.code)
      return null
    }
    if (data.scope !== undefined)
      valid(
        selectedScopes(data.scope)
          .split(' ')
          .every((s) => row.scope.split(' ').includes(s)),
        'invalid_scope',
      )
    if (refresh) db.prepare('UPDATE oauth_refresh SET used=1 WHERE token=?').run(digest)
    const access_token = secret()
    const refresh_token = row.renewable ? secret() : undefined
    const expires = refresh ? row.expires : now + (row.renewable ? 30 * day : lifetime * 1000)
    const expires_in = Math.min(lifetime, Math.floor((expires - now) / 1000))
    db.prepare('UPDATE oauth_grants SET access=?,access_expires=?,expires=? WHERE code=?').run(
      hash(access_token),
      now + expires_in * 1000,
      expires,
      row.code,
    )
    if (refresh_token)
      db.prepare('INSERT INTO oauth_refresh VALUES(?,?,0)').run(hash(refresh_token), row.code)
    return { access_token, refresh_token, expires_in, token_type: 'Bearer', scope: row.scope }
  })
}

function html(res, content) {
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  )
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.end(`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sidequest · Доступ агента</title><style>
*{box-sizing:border-box}body{margin:0;background:#131421;color:#faf8ff;font:16px/1.5 system-ui,sans-serif}
main{width:min(100%,460px);margin:7vh auto;padding:24px;border-top:4px solid #ff6097;background:#212233;overflow-wrap:anywhere}
header{color:#ff83ac;letter-spacing:3px;font-weight:900}h1{font-size:25px;line-height:1.2}
p{color:#d5d4e5}strong{color:white}input,button{display:block;width:100%;margin:5px 0 14px;padding:12px;border:1px solid #595b72;background:#141523;color:white;font:inherit}
button{border:none;background:#ff75a1;color:#171625;font-weight:bold;cursor:pointer}button:last-child{background:#34364a;color:white;margin:0}
</style><main><header>SIDEQUEST</header>${content}</main></html>`)
}
const escape = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
function consent(res, nonce, request, message = '') {
  const callback = request && new URL(request.redirect_uri)
  html(
    res,
    `<h1>${request ? 'Разрешить создание миссий?' : 'Отключить всех агентов?'}</h1>
    ${
      request
        ? `<p>Приложение <strong>${escape(request.client.client_name)}</strong> сможет создавать миссии от вашего имени для вас, партнёра или обоих. Оно не получит доступ к списку миссий, правкам или файлам.</p>
    <p>Получатель кода<br><strong>${escape(callback.origin)}</strong></p>
    <p>${loopback(callback.hostname) ? 'Проверьте, что запустили подключение в программе на своём устройстве. ' : 'Имя приложения указал его разработчик. Проверьте домен получателя. '}
    Доступ на ${request.renewable ? '30 дней' : '15 минут'}. Отозвать его можно на странице /oauth/access.</p>`
        : '<p>Все выданные вашим аккаунтом разрешения MCP перестанут действовать. Миссии сохранятся.</p>'
    }
    ${message ? '<p role="alert">' + escape(message) + '</p>' : ''}
    <form method="post" action="${request ? '/oauth/authorize' : '/oauth/access'}">
    <input type="hidden" name="nonce" value="${nonce}">
    <label>Логин Sidequest<input name="login" autocomplete="username" required></label>
    <label>Пароль<input type="password" name="password" autocomplete="current-password" required></label>
    <button name="decision" value="allow">${request ? 'Разрешить' : 'Отозвать доступ'}</button>
    <button name="decision" value="deny" formnovalidate>Отмена</button></form>`,
  )
}

export function mcpRoutes(db, publicUrl, bot, login, readJson) {
  init(db)
  const issuer = new URL(publicUrl).origin
  const resource = issuer + '/mcp'
  const metadata = issuer + '/.well-known/oauth-protected-resource/mcp'
  const pending = new Map()
  let registrations = [],
    documents = []
  function cleanup(now) {
    for (const [key, value] of pending) if (value.expires <= now) pending.delete(key)
    db.prepare('DELETE FROM oauth_grants WHERE expires<=?').run(now)
    db.prepare(
      'DELETE FROM oauth_clients WHERE created<? AND NOT EXISTS (SELECT 1 FROM oauth_grants WHERE client=oauth_clients.id)',
    ).run(now - 90 * day)
  }
  const cookie = '__Host-sidequest-oauth'
  return async function route(req, res, path, json) {
    if (!routes.has(path)) return false
    const url = new URL(req.url, issuer)
    res.setHeader('Referrer-Policy', req.method === 'GET' ? 'same-origin' : 'no-referrer')
    const get = req.method === 'GET'
    const post = req.method === 'POST'
    try {
      if (path === '/mcp') {
        if (req.headers.origin !== undefined && req.headers.origin !== issuer) {
          res.statusCode = 403
          return json({ error: 'invalid_origin' })
        }
        const bearer = req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/i)?.[1]
        const grant =
          bearer &&
          db
            .prepare(
              'SELECT user,client,resource FROM oauth_grants WHERE access=? AND resource=? AND access_expires>?',
            )
            .get(hash(bearer), resource, Date.now())
        if (!grant || url.searchParams.has('access_token')) {
          res.statusCode = 401
          res.setHeader(
            'WWW-Authenticate',
            `Bearer resource_metadata="${metadata}", scope="${scope}"` +
              (req.headers.authorization ? ', error="invalid_token"' : ''),
          )
          return json({ error: 'invalid_token' })
        }
        if (!post) {
          res.setHeader('Allow', 'POST')
          res.writeHead(405)
          return res.end()
        }
        const body = await readJson(req, 65536)
        const active = db
          .prepare('SELECT 1 FROM oauth_grants WHERE access=? AND access_expires>?')
          .get(hash(bearer), Date.now())
        valid(active, 'invalid_token', 401)
        return rpc(db, bot, grant, req.headers, body, res, json)
      }
      if (get && path === '/.well-known/oauth-authorization-server')
        return json({
          issuer,
          authorization_endpoint: issuer + '/oauth/authorize',
          token_endpoint: issuer + '/oauth/token',
          registration_endpoint: issuer + '/oauth/register',
          revocation_endpoint: issuer + '/oauth/revoke',
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          token_endpoint_auth_methods_supported: methods,
          revocation_endpoint_auth_methods_supported: methods,
          code_challenge_methods_supported: ['S256'],
          scopes_supported: scopes,
          authorization_response_iss_parameter_supported: true,
          client_id_metadata_document_supported: true,
        })
      if (get && path.startsWith('/.well-known/oauth-protected-resource'))
        return json({
          resource,
          authorization_servers: [issuer],
          scopes_supported: [scope],
          bearer_methods_supported: ['header'],
          resource_name: 'Sidequest',
        })
      const now = Date.now()
      if (post && path === '/oauth/register') {
        registrations = registrations.filter((t) => now - t < 60000)
        valid(registrations.length < 30, 'temporarily_unavailable', 429)
        registrations.push(now)
        const body = await readJson(req, 16384)
        valid(!Array.isArray(body), 'invalid_client_metadata')
        cleanup(now)
        valid(
          db.prepare('SELECT count(*) n FROM oauth_clients').get().n < 2000,
          'temporarily_unavailable',
          429,
        )
        const result = register(db, body)
        res.statusCode = 201
        return json(result)
      }
      if (post && (path === '/oauth/token' || path === '/oauth/revoke')) {
        const data = await form(req)
        const client = authenticate(db, req.headers, data)
        if (path === '/oauth/revoke') {
          valid(data.token)
          const digest = hash(data.token)
          db.prepare(
            'DELETE FROM oauth_grants WHERE client=? AND (access=? OR code IN (SELECT grant_id FROM oauth_refresh WHERE token=?))',
          ).run(client, digest, digest)
          return json({})
        }
        valid(!('resource' in data) || data.resource === resource, 'invalid_target')
        const result = exchange(db, client, resource, data)
        valid(result, 'invalid_grant')
        return json(result)
      }
      valid(path === '/oauth/authorize' || path === '/oauth/access', 'invalid_request', 405)
      cleanup(now)
      if (get) {
        valid(pending.size < 256, 'temporarily_unavailable', 429)
        let request
        if (path === '/oauth/authorize') {
          const {
            response_type,
            redirect_uri,
            client_id,
            code_challenge,
            code_challenge_method,
            state,
            resource: target,
            scope: requested,
          } = parseParams(url.searchParams)
          valid(response_type === 'code', 'unsupported_response_type')
          valid(target === undefined || target === resource, 'invalid_target')
          valid(code_challenge_method === 'S256' && /^[a-zA-Z0-9_-]{43}$/.test(code_challenge ?? ''))
          valid(!state || state.length <= 2048)
          if (client_id?.startsWith('https://')) {
            documents = documents.filter((t) => now - t < 60000)
            valid(documents.length < 30, 'temporarily_unavailable', 429)
            documents.push(now)
          }
          const client = await resolveClient(db, client_id)
          valid(client.redirect_uris.includes(redirect_uri), 'invalid_redirect_uri')
          request = {
            client_id,
            client,
            redirect_uri,
            state,
            code_challenge,
            scope: selectedScopes(requested),
            renewable: client.grant_types.includes('refresh_token'),
          }
        }
        const nonce = secret(),
          browser = secret()
        pending.set(nonce, { request, path, browser: hash(browser), expires: now + 600000 })
        res.setHeader(
          'Set-Cookie',
          cookie + '=' + browser + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600',
        )
        return consent(res, nonce, request)
      }
      valid(post && req.headers.origin === issuer, 'invalid_request', 403)
      const data = await form(req)
      const state = pending.get(data.nonce)
      const browser = req.headers.cookie?.match(/(?:^|; *)__Host-sidequest-oauth=([\w-]{43})(?:;|$)/)?.[1]
      valid(
        state &&
          state.path === path &&
          browser &&
          state.browser === hash(browser) &&
          state.expires > Date.now(),
        'invalid_request',
        403,
      )
      const { request } = state
      valid(['allow', 'deny'].includes(data.decision))
      let user
      if (data.decision === 'allow') {
        try {
          user = await login(data.login, data.password)
        } catch (e) {
          if (![400, 401, 429].includes(e.status)) throw e
          res.statusCode = e.status
          return consent(res, data.nonce, request, e.message)
        }
      }
      valid(pending.delete(data.nonce) && state.expires > Date.now())
      if (!request) {
        if (user) db.prepare('DELETE FROM oauth_grants WHERE user=?').run(user)
        return html(res, user ? '<h1>Доступ отозван</h1>' : '<h1>Без изменений</h1>')
      }
      const callback = new URL(request.redirect_uri)
      if (request.state !== undefined) callback.searchParams.set('state', request.state)
      callback.searchParams.set('iss', issuer)
      if (!user) callback.searchParams.set('error', 'access_denied')
      else {
        const code = secret()
        db.prepare(
          `INSERT INTO oauth_grants(code,client,user,resource,redirect,challenge,scope,renewable,expires)
          VALUES(?,?,?,?,?,?,?,?,?)`,
        ).run(
          hash(code),
          request.client_id,
          user,
          resource,
          request.redirect_uri,
          request.code_challenge,
          request.scope,
          Number(request.renewable),
          Date.now() + 60000,
        )
        callback.searchParams.set('code', code)
      }
      res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
      res.writeHead(303, { Location: callback.href })
      return res.end()
    } catch (e) {
      if (!e.status) throw e
      res.statusCode = e.status
      if (e.status === 401)
        res.setHeader(
          'WWW-Authenticate',
          path === '/mcp'
            ? `Bearer resource_metadata="${metadata}", error="invalid_token"`
            : 'Basic realm="Sidequest"',
        )
      return json({ error: e.oauth ?? 'invalid_request' })
    }
  }
}
