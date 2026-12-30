const endpoint = 'https://api.novita.ai/openai/v1'
const balanceUrl = 'https://api.novita.ai/openapi/v1/billing/balance/detail'
const sdk = '@ai-sdk/openai-compatible'
const id = 'novita'

function keyOf(auth) {
  return auth?.type === 'api' && typeof auth.key === 'string' ? auth.key.trim() : ''
}

// Never propagate a response body, request headers or network exception to the host log.
async function readJson(url, key, signal) {
  const timeout = AbortSignal.timeout(10000)
  let response
  try {
    response = await fetch(url, {
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: {
        ...(key && { Authorization: 'Bearer ' + key }),
        Accept: 'application/json',
        'Content-Type': 'application/json'
      }
    })
  } catch {
    throw new Error(timeout.aborted ? 'Novita timed out' : 'Could not reach Novita')
  }
  if (!response.ok) {
    const status = response.status
    const error = new Error('Novita HTTP ' + status)
    if (status === 401 || status === 403) {
      error.message += ' — check your API key and permissions'
      // A restricted billing permission alone must not disable inference.
      if (status === 401 || url !== balanceUrl) error.signIn = 'expired'
    } else if (status === 402) error.message += ' — check your Novita balance'
    else if (status === 429) error.message += ' — retry later'
    throw error
  }
  try {
    return await response.json()
  } catch {
    throw new Error('Invalid JSON from Novita')
  }
}

function number(value) {
  if (typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value.trim())) value = Number(value)
  return Number.isFinite(value) ? value : undefined
}

function costOf(m) {
  // Decimal rates are USD per million tokens. Legacy integers use 1/10,000 USD.
  function rate(field, legacy) {
    const item = m.pricing?.[field]
    const decimal = number(item?.price_per_m_decimal)
    const scaled = number(item?.price_per_m ?? legacy)
    const price = decimal ?? (scaled === undefined ? undefined : scaled / 10000)
    return price >= 0 ? price : undefined
  }
  const input = rate('prompt', m.input_token_price_per_m)
  const output = rate('completion', m.output_token_price_per_m)
  if (input === undefined || output === undefined) return undefined
  const read = rate('input_cache_read'),
    write = rate('input_cache_write')
  const cache = { ...(read !== undefined && { read }), ...(write !== undefined && { write }) }
  return { input, output, ...(Object.keys(cache).length && { cache }) }
}

const has = (list, item) => Array.isArray(list) && list.includes(item)
const modalities = (list) =>
  Object.fromEntries(['text', 'image', 'audio', 'video', 'pdf'].map((k) => [k, has(list, k)]))
const limit = (value) => (Number.isSafeInteger(value) && value > 0 ? value : 0)

function chatModel(m) {
  if (
    typeof m?.id !== 'string' ||
    !m.id.trim() ||
    m.id === '__proto__' ||
    number(m.status) !== 1 ||
    !has(m.endpoints, 'chat/completions') ||
    !has(m.input_modalities, 'text') ||
    !has(m.output_modalities, 'text')
  )
    return null
  const input = modalities(m.input_modalities)
  const reasoning = has(m.features, 'reasoning')
  const cost = costOf(m)
  return {
    id: m.id,
    providerID: id,
    name: [m.display_name, m.title, m.id].find((v) => typeof v === 'string' && v.trim()),
    api: { id: m.id, url: endpoint, npm: sdk },
    status: 'active',
    headers: {},
    options: {},
    variants: {},
    limit: { context: limit(number(m.context_size)), output: limit(number(m.max_output_tokens)) },
    capabilities: {
      toolcall: has(m.features, 'function-calling'),
      reasoning,
      interleaved: reasoning ? { field: 'reasoning_content' } : false,
      attachment: input.image || input.audio || input.video || input.pdf,
      input,
      output: modalities(m.output_modalities)
    },
    ...(m.is_tiered_billing === true && { tag: 'Tiered' }),
    ...(cost && { cost })
  }
}

async function catalog(key, signal) {
  const body = await readJson(endpoint + '/models', key, signal)
  const rows = Array.isArray(body?.data) ? body.data.map(chatModel).filter(Boolean) : []
  if (!rows.length) throw new Error('No active Chat Completions models in Novita response')
  return rows
}

// OpenCode 1 runs provider.models before adding config-defined providers to its
// database. Seed the config from Novita's public catalog in that host only.
function configModel({ id, name, limit, capabilities: c, cost }) {
  const enabled = (flags) => Object.keys(flags).filter((k) => flags[k])
  return {
    id,
    name,
    limit,
    reasoning: c.reasoning,
    attachment: c.attachment,
    tool_call: c.toolcall,
    interleaved: c.interleaved,
    modalities: { input: enabled(c.input), output: enabled(c.output) },
    ...(cost && {
      cost: {
        input: cost.input,
        output: cost.output,
        cache_read: cost.cache?.read,
        cache_write: cost.cache?.write
      }
    })
  }
}

async function usage(getAuth) {
  const key = keyOf(await getAuth())
  if (!key) return {}
  try {
    const data = await readJson(balanceUrl, key)
    const units = number(data?.availableBalance)
    if (!Number.isSafeInteger(units)) throw new Error('Invalid available balance from Novita')
    const usd = units / 10000
    const text = (usd < 0 ? '-$' : '$') + Math.abs(usd).toFixed(units % 100 ? 4 : 2)
    // A key can still serve requests with non-positive credit. Avoid a routing cutoff.
    return { kind: 'balance', balance: text, windows: [] }
  } catch (error) {
    return { error: error.message, windows: [], ...(error.signIn && { signIn: error.signIn }) }
  }
}

export default async function NovitaPlugin(ctx = {}) {
  return {
    async config(cfg) {
      cfg.provider ??= {}
      if (cfg.provider[id]) return
      const provider = { name: 'Novita AI', npm: sdk, api: endpoint, models: {} }
      cfg.provider[id] = provider
      if (
        ctx.serverUrl &&
        !ctx.magpie &&
        !cfg.disabled_providers?.includes(id) &&
        (!cfg.enabled_providers || cfg.enabled_providers.includes(id))
      ) {
        const rows = await catalog().catch(() => [])
        provider.models = Object.fromEntries(rows.map((m) => [m.id, configModel(m)]))
      }
    },
    auth: {
      provider: id,
      keysUrl: 'https://novita.ai/settings/key-management',
      methods: [{ type: 'api', label: 'Novita AI API key', placeholder: 'Paste your Novita API key' }],
      async loader(getAuth) {
        const apiKey = keyOf(await getAuth())
        if (!apiKey) throw new Error('Sign in with a Novita API key')
        // The host streams the Chat Completions response and handles agent protocol conversion.
        return { baseURL: endpoint, apiKey }
      },
      usage
    },
    provider: {
      id,
      async models(provider, { auth, signal, local } = {}) {
        const key = keyOf(auth)
        if (!key || local) return provider.models
        try {
          const rows = await catalog(key, signal)
          return Object.fromEntries(rows.map((m) => [m.id, m]))
        } catch (error) {
          if (error.signIn || signal?.aborted) throw error
          if (Object.keys(provider.models ?? {}).length) {
            // Even a 200 with malformed JSON must keep Magpie's last good account catalog.
            return {
              ...provider.models,
              [Symbol.for('magpie.fellBack')]: true,
              [Symbol.for('magpie.fellBackWhy')]: error.message
            }
          }
          throw new Error('Cannot load Novita models. ' + error.message)
        }
      }
    }
  }
}
