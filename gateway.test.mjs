// Opt in to billable tests against a running local Magpie gateway. No agent settings are changed.
import assert from 'node:assert/strict'
import test from 'node:test'

const model = process.env.MAGPIE_TEST_MODEL
const addr = process.env.MAGPIE_ADDR
const live = model && addr ? test : test.skip
const prompt = 'What is 7+12? Reply with the number only.'
const messages = [{ role: 'user', content: prompt }]

async function request(path, body) {
  assert.match(addr, /^127\.0\.0\.1:\d+$/, 'Use an isolated loopback Magpie gateway')
  assert.match(model, /^novita\/.+/)
  return fetch('http://' + addr + '/v1/' + path, {
    redirect: 'error',
    signal: AbortSignal.timeout(60000),
    ...(body && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, ...body })
    })
  })
}

async function json(path, body) {
  const res = await request(path, body)
  assert.equal(res.status, 200, path + ' returned HTTP ' + res.status)
  return res.json()
}

live('gateway lists the selected model', async () => {
  assert.ok((await json('models')).data.some((m) => m.id === model))
})

live('streaming Chat Completions includes reasoning, answer and terminator', async () => {
  const r = await request('chat/completions', {
    messages,
    stream: true,
    reasoning_effort: 'high',
    max_tokens: 512
  })
  assert.equal(r.status, 200)
  assert.match(r.headers.get('content-type'), /text\/event-stream/)
  const frames = (await r.text())
    .split(/\r?\n/)
    .filter((l) => l.startsWith('data:'))
    .map((l) => l.slice(5).trim())
  assert.equal(frames.pop(), '[DONE]')
  const deltas = frames.map((f) => JSON.parse(f).choices?.[0]?.delta).filter(Boolean)
  assert.ok(
    deltas.some((d) => d.reasoning_content || d.reasoning),
    'Select a model that emits reasoning'
  )
  assert.match(deltas.map((d) => d.content).join(''), /19/)
})

live('tool request, parsed arguments, tool result and final reply', async () => {
  const history = [{ role: 'user', content: 'Use lookup to get the code for Oslo. Return only the code.' }]
  const tools = [
    {
      type: 'function',
      function: {
        name: 'lookup',
        description: 'Get a code by city',
        parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] }
      }
    }
  ]
  const ask = async () =>
    (await json('chat/completions', { messages: history, tools, max_tokens: 512 })).choices[0].message
  const assistant = await ask()
  const call = assistant.tool_calls?.[0]
  assert.equal(call?.function.name, 'lookup')
  assert.equal(JSON.parse(call.function.arguments).city, 'Oslo')
  assert.ok(call.id)
  history.push(assistant, { role: 'tool', tool_call_id: call.id, content: 'OS-72' })
  assert.match((await ask()).content, /OS-72/)
})

live('Claude Messages and Codex Responses round trips', async () => {
  const claude = await json('messages', { messages, max_tokens: 512 })
  assert.ok(claude.content.some((c) => c.type === 'text' && c.text.includes('19')))
  const codex = await json('responses', { input: prompt, max_output_tokens: 512 })
  assert.ok(codex.output.some((o) => o.type === 'message' && o.content.some((c) => c.text?.includes('19'))))
})

live('invalid input returns a structured client error', async () => {
  const r = await request('chat/completions', { messages: [], max_tokens: 1 })
  assert.equal(r.status, 400)
  assert.ok((await r.json()).error?.message)
})
