// 模型层：只认一个 OpenAI 兼容接口。
// 本机的 llama.cpp / ollama / LM Studio，云端的 DeepSeek / OpenAI，都是它——改 baseURL 就换。

export function resolveProvider(house, agent) {
  const name = !agent.model || agent.model === 'default' ? house.model.default : agent.model
  const provider = house.model.providers[name]
  if (!provider) throw new Error(`没有模型档 "${name}"——写进 house.json 的 model.providers 里`)
  return { name, model: provider.model ?? provider.type ?? 'default', ...provider }
}

export async function chat(house, agent, messages, opts = {}) {
  const p = resolveProvider(house, agent)
  // mock 档：不联网、不花钱，用来把「一句话进来 → 出口闸 → 记日记」整条链路跑通。
  // 给别人装的时候先跑 mock，确认链路通了再接真模型。
  if (p.type === 'mock') {
    const last = [...messages].reverse().find((m) => m.role === 'user')?.content ?? ''
    return { text: `（mock 档，没连真模型）收到：${String(last).slice(0, 120)}`, provider: 'mock', model: 'mock', ms: 0, usage: null }
  }
  const url = `${String(p.baseURL).replace(/\/+$/, '')}/chat/completions`
  const body = {
    model: p.model ?? 'local',
    messages,
    temperature: opts.temperature ?? p.temperature ?? 0.7,
    max_tokens: opts.maxTokens ?? p.maxTokens ?? 400,
    stream: false,
  }
  // Qwen3 这类带思考的模型：关掉思考，否则 400 token 全花在"想"上，正文是空的。
  if (p.thinking === false) body.chat_template_kwargs = { enable_thinking: false }
  if (p.extraBody) Object.assign(body, p.extraBody)

  const headers = { 'content-type': 'application/json' }
  if (p.apiKey) headers.authorization = `Bearer ${p.apiKey}`

  const started = Date.now()
  let res
  try {
    res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(opts.timeoutMs ?? p.timeoutMs ?? 90000),
    })
  } catch (e) {
    throw new Error(`连不上模型服务 ${url}：${e.message}`)
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    throw new Error(`模型服务回了 ${res.status}：${detail.slice(0, 300)}`)
  }
  const json = await res.json()
  const text = (json.choices?.[0]?.message?.content ?? '').trim()
  if (!text) throw new Error('模型回了空内容（可能是思考模式没关，或 max_tokens 太小）')

  return {
    text,
    provider: p.name,
    model: body.model,
    ms: Date.now() - started,
    usage: json.usage ?? null,
  }
}

