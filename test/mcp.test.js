import test from 'node:test'
import https from 'node:https'
import { Resolver } from 'node:dns/promises'
import { Readable } from 'node:stream'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { app } from '../server/app.js'
import { openDB, account } from '../server/db.js'
import { listMissions } from '../server/missions.js'

const issuer = 'https://missions.example.org'
const resource = issuer + '/mcp'
const redirect_uri = 'http://127.0.0.1:4141/callback'
const verifier = randomBytes(32).toString('base64url')
const challenge = createHash('sha256').update(verifier).digest('base64url')
const authPath = '/oauth/authorize'
const createArgs = {
  title: 'Купить хлеб',
  who: 'together',
  type: 'shopping',
  items: [{ name: 'Хлеб' }],
  requestId: 'retry-1',
}
const call = (args = createArgs) => ({
  jsonrpc: '2.0',
  id: 1,
  method: 'tools/call',
  params: { name: 'create_mission', arguments: args },
})
const post = (body, headers = {}) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
})
const form = (data, headers) => ({ method: 'POST', headers, body: new URLSearchParams(data) })

async function setup(t) {
  const db = openDB(':memory:')
  await account(db, 'one', 'Саша', 'test-fixture')
  await account(db, 'two', 'Катя', 'test-fixture')
  const server = app(db, { publicUrl: issuer, token: 'test:stub' })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.close()
    db.close()
  })
  const send = (path, init) =>
    fetch('http://127.0.0.1:' + server.address().port + path, { redirect: 'manual', ...init })
  const rpc = (key, body, headers) => send('/mcp', post(body, { authorization: 'Bearer ' + key, ...headers }))
  async function client(method = 'none') {
    const response = await send(
      '/oauth/register',
      post({
        client_name: '<Test>',
        token_endpoint_auth_method: method,
        redirect_uris: [redirect_uri],
        grant_types: ['authorization_code', 'refresh_token'],
      }),
    )
    assert.equal(response.status, 201)
    const { client_id, client_secret } = await response.json()
    assert.equal(!!client_secret, method !== 'none')
    const authorize = (extra = {}) =>
      send(
        authPath +
          '?' +
          new URLSearchParams({
            response_type: 'code',
            client_id,
            redirect_uri,
            resource,
            state: 'one two',
            code_challenge: challenge,
            code_challenge_method: 'S256',
            ...extra,
          }),
      )
    const token = (data, credentials = client_secret, path = '/oauth/token') => {
      const basic = method === 'client_secret_basic'
      const headers = basic
        ? { authorization: 'Basic ' + Buffer.from(client_id + ':' + credentials).toString('base64') }
        : {}
      return send(
        path,
        form(
          {
            resource,
            ...(basic ? {} : { client_id }),
            ...(method === 'client_secret_post' ? { client_secret: credentials } : {}),
            ...data,
          },
          headers,
        ),
      )
    }
    return { authorize, token }
  }
  async function page(response, path = authPath) {
    assert.equal(response.status, 200)
    const html = await response.text()
    const nonce = html.match(/name="nonce" value="([^"]+)"/)[1]
    const cookie = response.headers.get('set-cookie').split(';')[0]
    const submit = (extra = {}, headers = {}) =>
      send(
        path,
        form(
          { login: 'two', password: 'test-fixture', decision: 'allow', nonce, ...extra },
          { origin: issuer, cookie, ...headers },
        ),
      )
    return { submit, html }
  }
  async function grant(c) {
    const { submit } = await page(await c.authorize())
    const redirect = await submit()
    assert.equal(redirect.status, 303)
    const url = new URL(redirect.headers.get('location'))
    assert.equal(url.searchParams.get('iss'), issuer)
    assert.equal(url.searchParams.get('state'), 'one two')
    return {
      grant_type: 'authorization_code',
      code: url.searchParams.get('code'),
      redirect_uri,
      code_verifier: verifier,
    }
  }
  return { send, db, client, page, grant, rpc }
}

for (const method of ['none', 'client_secret_basic', 'client_secret_post']) {
  test(
    'DCR and PKCE with ' + method + ': create as the approving user, rotate and revoke on replay',
    async (t) => {
      const { client, grant, rpc, db } = await setup(t)
      const c = await client(method)
      const code = await grant(c)
      if (method !== 'none') assert.equal((await c.token(code, 'wrong')).status, 401)
      const result = await c.token(code)
      assert.equal(result.status, 200)
      const { access_token, refresh_token, scope } = await result.json()
      assert.equal(scope, 'missions:create')
      assert.ok(refresh_token)
      const first = await (await rpc(access_token, call())).json()
      assert.equal(first.result.structuredContent.url, issuer + '/?mission=1')
      assert.deepEqual((await (await rpc(access_token, call())).json()).result, first.result)
      for (const extra of [
        { author: 1 },
        { who: 'invalid' },
        { title: 'Другое' },
        { due: '2098-02-31T12:00:00Z' },
        { documents: [] },
      ]) {
        const reply = await rpc(
          access_token,
          call({ ...createArgs, requestId: 'title' in extra ? 'retry-1' : 'other', ...extra }),
        )
        assert.equal((await reply.json()).result.isError, true)
      }
      assert.deepEqual(
        listMissions(db).map((m) => [m.author, m.assignee, m.together, m.items[0].name]),
        [[2, 1, true, 'Хлеб']],
      )
      const renew = { grant_type: 'refresh_token', refresh_token }
      const next = await (await c.token(renew)).json()
      assert.notEqual(next.refresh_token, refresh_token)
      assert.equal((await rpc(access_token, call())).status, 401)
      assert.equal((await rpc(next.access_token, call())).status, 200)
      assert.equal((await c.token(renew)).status, 400)
      assert.equal((await rpc(next.access_token, call())).status, 401)
    },
  )
}

test('Discovery, browser consent, decline, redirect and resource binding, one-time codes and password reset', async (t) => {
  const { send, client, page, grant, rpc, db } = await setup(t)
  const initial = await send('/mcp')
  assert.equal(initial.status, 401)
  assert.match(initial.headers.get('www-authenticate'), /oauth-protected-resource\/mcp/)
  const meta = await (await send('/.well-known/oauth-protected-resource/mcp')).json()
  assert.equal(meta.resource, resource)
  assert.deepEqual(meta.authorization_servers, [issuer])
  const as = await (await send('/.well-known/oauth-authorization-server')).json()
  assert.equal(as.registration_endpoint, issuer + '/oauth/register')
  assert.deepEqual(as.code_challenge_methods_supported, ['S256'])
  for (const url of [
    'http://example.org',
    'https://example.org/#bad',
    'javascript:alert(1)',
    'http://localhost.example.org/',
  ]) {
    assert.equal((await send('/oauth/register', post({ redirect_uris: [url] }))).status, 400)
  }
  const c = await client()
  for (const extra of [
    { redirect_uri: redirect_uri + 'evil' },
    { resource: issuer + '/api' },
    { scope: 'admin' },
    { code_challenge_method: 'plain' },
    { client_id: 'https://127.0.0.1/client.json' },
  ]) {
    const response = await c.authorize(extra)
    assert.equal(response.status, 400)
    assert.equal(response.headers.get('location'), null)
  }
  const { submit, html } = await page(await c.authorize())
  assert.ok(html.includes('&lt;Test&gt;'))
  assert.ok(html.includes('127.0.0.1:4141'))
  assert.equal((await submit({}, { origin: 'https://other.example.org' })).status, 403)
  assert.equal((await submit({}, { cookie: '' })).status, 403)
  assert.equal((await submit({ password: 'invalid' })).status, 401)
  const denied = new URL((await submit({ decision: 'deny' })).headers.get('location'))
  assert.equal(denied.searchParams.get('error'), 'access_denied')
  assert.equal(denied.searchParams.has('code'), false)
  assert.equal((await submit()).status, 403)
  const code = await grant(c)
  for (const extra of [{ resource: issuer }, { code_verifier: verifier + '0' }, { redirect_uri: issuer }])
    assert.equal((await c.token({ ...code, ...extra })).status, 400)
  assert.equal((await (await client()).token(code)).status, 400)
  const { access_token } = await (await c.token(code)).json()
  assert.equal((await rpc(access_token, call())).status, 200)
  assert.equal((await c.token(code)).status, 400)
  assert.equal((await rpc(access_token, call())).status, 401)
  const fresh = await (await c.token(await grant(c))).json()
  await account(db, 'two', 'Катя', 'rotated-fixture', true)
  assert.equal((await rpc(fresh.access_token, call())).status, 401)
})

test('Stateless MCP supports modern and legacy clients, checks headers and exposes only creation', async (t) => {
  const { send, client, grant, rpc, page, db } = await setup(t)
  const c = await client()
  const { access_token: key } = await (await c.token(await grant(c))).json()
  assert.equal((await rpc(key, call(), { origin: 'https://other.example.org' })).status, 403)
  const req = (method, params) => ({ jsonrpc: '2.0', id: 1, method, params })
  const legacy = await (await rpc(key, req('initialize', { protocolVersion: '2025-11-25' }))).json()
  assert.equal(legacy.result.protocolVersion, '2025-11-25')
  assert.equal((await rpc(key, { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202)
  assert.equal(
    (await send('/api/state', { headers: { authorization: 'Bearer ' + key, 'X-Sidequest': '1' } })).status,
    200,
  )
  assert.equal(
    await (
      await send('/api/state', { headers: { authorization: 'Bearer ' + key, 'X-Sidequest': '1' } })
    ).json(),
    null,
  )
  const modern = (method, body = {}, headers = {}) =>
    rpc(
      key,
      req(method, {
        ...body,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      }),
      { 'mcp-method': method, 'mcp-protocol-version': '2026-07-28', ...headers },
    )
  assert.ok((await (await modern('server/discover')).json()).result.supportedVersions.includes('2026-07-28'))
  assert.deepEqual(
    (await (await modern('tools/list')).json()).result.tools.map((t) => t.name),
    ['create_mission'],
  )
  assert.equal((await modern('tools/call', call().params, { 'mcp-name': 'edit_mission' })).status, 400)
  assert.equal(listMissions(db).length, 0)
  const r = await modern('tools/call', call().params, { 'mcp-name': 'create_mission' })
  assert.equal((await r.json()).result.isError, false)
  const access = await page(await send('/oauth/access'), '/oauth/access')
  assert.equal((await access.submit()).status, 200)
  assert.equal((await rpc(key, call())).status, 401)
  const fresh = await (await c.token(await grant(c))).json()
  assert.equal((await c.token({ token: fresh.refresh_token }, undefined, '/oauth/revoke')).status, 200)
  assert.equal((await rpc(fresh.access_token, call())).status, 401)
})

test('CIMD binds the exact document and callback, rejects private addresses before HTTPS', async (t) => {
  const { client, send, grant, rpc } = await setup(t)
  const c = await client()
  const client_id = 'https://agent.example.org/client.json'
  const authorize = () => c.authorize({ client_id })
  const doc = { client_id, client_name: 'Agent', redirect_uris: [redirect_uri] }
  let ip = '192.168.1.1'
  t.mock.method(Resolver.prototype, 'resolve4', async () => [ip])
  const request = t.mock.method(https, 'get', (url, opts, cb) => {
    assert.equal(url.href, client_id)
    opts.lookup(url.hostname, {}, (err, address) => assert.equal(address, ip))
    const res = Object.assign(Readable.from([JSON.stringify(doc)]), {
      statusCode: 200,
      headers: { 'content-type': 'application/json' },
    })
    cb(res)
    return res
  })
  assert.equal((await authorize()).status, 400)
  assert.equal(request.mock.callCount(), 0)
  ip = '93.184.216.34'
  doc.client_id = client_id + '2'
  assert.equal((await authorize()).status, 400)
  doc.client_id = client_id
  const code = await grant({ authorize })
  const exchange = (id) => send('/oauth/token', form({ ...code, client_id: id, resource }))
  assert.equal((await exchange(client_id + '2')).status, 400)
  const { access_token, refresh_token } = await (await exchange(client_id)).json()
  assert.equal(refresh_token, undefined)
  assert.equal((await (await rpc(access_token, call())).json()).result.structuredContent.id, 1)
  assert.equal(request.mock.callCount(), 2)
})

test('Tool resolves saved places relative to the approving account and respects the deadline offset', async (t) => {
  const { client, grant, rpc, db } = await setup(t)
  const c = await client()
  const { access_token } = await (await c.token(await grant(c))).json()
  const invoke = async (args) => (await (await rpc(access_token, call(args))).json()).result
  const partner = { name: 'Office', lat: 45, lng: 10 }
  const home = { name: 'Home', lat: 46, lng: 11 }
  const insert = db.prepare('INSERT INTO places(slot,place) VALUES(?,?)')
  insert.run('work1', JSON.stringify(partner))
  insert.run('home', JSON.stringify(home))
  const args = {
    title: 'Проверить почту',
    who: 'self',
    location: 'partner_work',
    due: '2098-01-02T18:00:00+03:00',
    lead: 10,
  }
  for (const extra of [{ location: 'my_work' }, { place: home }, { due: undefined }, { lead: 25 }]) {
    assert.equal((await invoke({ ...args, ...extra })).isError, true)
  }
  assert.equal((await invoke(args)).isError, false)
  assert.equal((await invoke({ ...args, who: 'partner', location: 'home' })).isError, false)
  const missions = listMissions(db).sort((a, b) => a.id - b.id)
  assert.deepEqual(
    missions.map((m) => [m.author, m.assignee, m.place]),
    [
      [2, 2, partner],
      [2, 1, home],
    ],
  )
  assert.equal(missions[0].due, Date.parse('2098-01-02T15:00:00Z'))
  assert.equal(missions[0].reminder, missions[0].due - 600000)
})
