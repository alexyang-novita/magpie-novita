import test from 'node:test'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import plugin from './index.mjs'
const hooks = await plugin()
const auth = { type: 'api', key: ' test-only ' }
test('preserves existing provider configuration', async () => {
  const cfg = {}
  await hooks.config(cfg)
  assert.equal(cfg.provider.novita.api, 'https://api.novita.ai/openai/v1')
  cfg.provider.novita.name = 'custom'
  await hooks.config(cfg)
  assert.equal(cfg.provider.novita.name, 'custom')
})
test('per-account auth and missing key', async () => {
  assert.equal((await hooks.auth.loader(async () => auth)).apiKey, 'test-only')
  await assert.rejects(hooks.auth.loader(async () => null))
})
test('only enabled text chat models, exact IDs, missing price is not zero', async (t) => {
  const row = {
    id: 'vendor/foo',
    status: 1,
    endpoints: ['chat/completions'],
    input_modalities: ['text'],
    output_modalities: ['text'],
    features: ['function-calling']
  }
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url, 'https://api.novita.ai/openai/v1/models')
    assert.equal(opts.headers.Authorization, 'Bearer test-only')
    return Response.json({
      data: [row, { ...row, id: 'inactive', status: 0 }, { ...row, id: 'other', endpoints: ['embeddings'] }]
    })
  })
  const models = await hooks.provider.models({ models: {} }, { auth })
  assert.deepEqual(Object.keys(models), [row.id])
  assert.equal(models[row.id].capabilities.toolcall, true)
  assert.equal(models[row.id].cost, undefined)
})
test('failed discovery does not leak key or erase existing list', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 503 }))
  const models = { existing: {} }
  const fallback = await hooks.provider.models({ models }, { auth })
  assert.equal(fallback[Symbol.for('magpie.fellBack')], true)
  assert.equal(fallback.existing, models.existing)
  await assert.rejects(hooks.provider.models({ models: {} }, { auth }), /Cannot load Novita models/)
})

const row = {
  id: 'test/chat',
  display_name: 'Test Chat',
  status: 1,
  endpoints: ['chat/completions'],
  input_modalities: ['text', 'image', 'audio', 'video'],
  output_modalities: ['text'],
  features: ['function-calling', 'reasoning'],
  context_size: 131072,
  max_output_tokens: 4096,
  pricing: {
    prompt: { price_per_m_decimal: '0.075', price_per_m: 1000 },
    completion: { price_per_m_decimal: '0.35' },
    input_cache_read: { price_per_m_decimal: '0.0005' },
    input_cache_write: { price_per_m: 800 }
  }
}
const discover = () => hooks.provider.models({ models: {} }, { auth })

test('real metadata shape, modalities, caching rates, tiered and legacy pricing', async (t) => {
  const legacy = {
    ...row,
    id: 'legacy',
    pricing: null,
    input_token_price_per_m: 0,
    output_token_price_per_m: 12000,
    input_modalities: ['text'],
    features: [],
    is_tiered_billing: true
  }
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      data: [
        row,
        legacy,
        {
          ...row,
          id: 'bad',
          pricing: { prompt: { price_per_m_decimal: '1usd' }, completion: { price_per_m_decimal: '0' } }
        }
      ]
    })
  )
  const models = await discover()
  const m = models[row.id]
  assert.equal(m.name, row.display_name)
  assert.deepEqual(m.limit, { context: 131072, output: 4096 })
  assert.deepEqual(m.cost, { input: 0.075, output: 0.35, cache: { read: 0.0005, write: 0.08 } })
  assert.equal(m.capabilities.reasoning, true)
  assert.equal(m.capabilities.toolcall, true)
  assert.equal(m.capabilities.interleaved.field, 'reasoning_content')
  for (const kind of row.input_modalities) assert.equal(m.capabilities.input[kind], true)
  assert.equal(models.legacy.capabilities.attachment, false)
  assert.equal(models.legacy.capabilities.toolcall, false)
  assert.deepEqual(models.legacy.cost, { input: 0, output: 1.2 })
  assert.equal(models.legacy.tag, 'Tiered')
  assert.equal(models.bad.cost, undefined)
})

test('invalid rows cannot discard good ones, empty or corrupt lists are errors', async (t) => {
  const responses = [
    Response.json({ data: [null, { ...row, id: 'bad', features: {}, endpoints: {} }, row] }),
    Response.json({ data: [] }),
    Response.json({}),
    new Response('not-json')
  ]
  t.mock.method(globalThis, 'fetch', async () => responses.shift())
  assert.deepEqual(Object.keys(await discover()), [row.id])
  for (let i = 0; i < 3; i++) await assert.rejects(discover(), /Cannot load Novita models/)
})

test('no network for missing credentials or local listing', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected request'))
  const provider = { models: {} }
  assert.equal(await hooks.provider.models(provider), provider.models)
  assert.equal(await hooks.provider.models(provider, { auth, local: true }), provider.models)
  assert.deepEqual(await hooks.auth.usage(async () => null), {})
  assert.equal(mock.mock.callCount(), 0)
})

test('balance preserves small credits and debt without disabling routing', async (t) => {
  const values = ['123400', '1', '-123', 0, 'unknown', null]
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url, 'https://api.novita.ai/openapi/v1/billing/balance/detail')
    assert.equal(opts.headers.Authorization, 'Bearer test-only')
    assert.equal(opts.redirect, 'error')
    return Response.json({ availableBalance: values.shift(), cashBalance: '9999999' })
  })
  for (const balance of ['$12.34', '$0.0001', '-$0.0123', '$0.00']) {
    assert.deepEqual(await hooks.auth.usage(async () => auth), { kind: 'balance', balance, windows: [] })
  }
  for (let i = 0; i < 2; i++)
    assert.match((await hooks.auth.usage(async () => auth)).error, /Invalid available/)
})

test('redacted HTTP errors distinguish expired keys, billing permissions and rate limits', async (t) => {
  let status = 401
  t.mock.method(globalThis, 'fetch', async () => new Response('secret: test-only', { status }))
  for (status of [401, 403, 402, 429, 503]) {
    const usage = await hooks.auth.usage(async () => auth)
    assert.match(usage.error, new RegExp('HTTP ' + status))
    assert.equal(usage.signIn, status === 401 ? 'expired' : undefined)
    assert.doesNotMatch(usage.error, /test-only/)
    await assert.rejects(discover(), (error) => {
      assert.equal(error.signIn, [401, 403].includes(status) ? 'expired' : undefined)
      assert.doesNotMatch(error.message, /test-only/)
      return error.message.includes(String(status))
    })
  }
})

test('API key rotation, cancellation and network exceptions do not leak credentials', async (t) => {
  const keys = []
  t.mock.method(globalThis, 'fetch', async (url, { headers, signal }) => {
    keys.push(headers.Authorization)
    signal.throwIfAborted()
    throw new Error(headers.Authorization)
  })
  await assert.rejects(discover(), /Could not reach Novita$/)
  const other = { ...auth, key: 'second' }
  assert.equal((await hooks.auth.usage(async () => other)).error, 'Could not reach Novita')
  await assert.rejects(hooks.provider.models({ models: { old: {} } }, { auth, signal: AbortSignal.abort() }))
  assert.deepEqual(keys, ['Bearer test-only', 'Bearer second', 'Bearer test-only'])
})

test('Magpie discovery metadata and both OpenCode entry points', async () => {
  const pkg = (await import('./package.json', { with: { type: 'json' } })).default
  assert.ok(pkg.keywords.includes('magpie-plugin') && pkg.keywords.includes('opencode-plugin'))
  assert.equal(pkg.magpie.name, 'Novita AI')
  assert.ok(pkg.magpie.icon.startsWith('data:image/svg+xml;base64,'))
  const svg = readFileSync(new URL('./icon.svg', import.meta.url), 'utf8')
  assert.equal(Buffer.from(pkg.magpie.icon.split(',')[1], 'base64').toString(), svg)
  assert.match(svg, /viewBox="0 0 24 24"/)
  assert.match(svg, /fill="#23D57C"/)
  assert.equal(svg.match(/<path\b/g)?.length, 1, 'Use the standalone Novita mark')
  assert.equal(hooks.auth.keysUrl, 'https://novita.ai/settings/key-management')
  for (const lang of ['en', 'zh']) assert.ok(Buffer.byteLength(pkg.magpie.summary[lang]) <= 300)
  assert.equal((await import('magpie-novita/server')).default, plugin)
  const v2 = await import('magpie-novita')
  assert.equal(typeof v2.default.setup, 'function')
  assert.equal(v2.default.id, pkg.name)
})

test('OpenCode 1 bootstraps only its own config without a Bearer header', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url, 'https://api.novita.ai/openai/v1/models')
    assert.ok(!('Authorization' in opts.headers))
    return Response.json({ data: [row] })
  })
  const ctx = { serverUrl: new URL('http://localhost:4096') }
  const oc = await plugin(ctx),
    cfg = {}
  await oc.config(cfg)
  const model = cfg.provider.novita.models[row.id]
  assert.equal(model.tool_call, true)
  assert.equal(model.cost.cache_read, 0.0005)
  assert.deepEqual(model.modalities.input, row.input_modalities)
  await oc.config(cfg)
  await oc.config({ disabled_providers: ['novita'] })
  await (await plugin({ ...ctx, magpie: {} })).config({})
  assert.equal(mock.mock.callCount(), 1)
})

test(
  'OpenCode 2 adapter advertises the signed-in provider and passes through its key',
  { timeout: 3000 },
  async (t) => {
    const v2 = (await import('magpie-novita')).default
    const ready = Promise.withResolvers()
    let listing, transform, sdk, method
    const editor = {
      add(info) {
        listing = info
      }
    }
    t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [row] }))
    const dispose = await v2.setup({
      integration: {
        transform(fn) {
          fn({
            method: {
              update(value) {
                method = value.method
              }
            }
          })
        },
        connection: {
          active: async () => ({ type: 'credential', id: 'one' }),
          resolve: async () => ({ type: 'key', key: 'test-only' })
        }
      },
      provider: {
        transform(fn) {
          transform = fn
          fn(editor)
        },
        reload() {
          transform(editor)
          ready.resolve()
        }
      },
      aisdk: {
        hook(name, fn) {
          sdk = fn
        }
      }
    })
    await ready.promise
    assert.equal(method.type, 'key')
    assert.equal(listing.info.id, 'novita')
    assert.equal(listing.models[0].modelID, row.id)
    assert.ok(listing.models[0].capabilities.tools)
    const options = { fetch: async (url, opts) => opts.headers.get('authorization') }
    await sdk({ options })
    const token = await options.fetch(listing.info.settings.baseURL + '/chat/completions', {
      headers: { Authorization: 'Bearer ' + options.apiKey }
    })
    assert.equal(token, 'Bearer test-only')
    dispose()
  }
)
