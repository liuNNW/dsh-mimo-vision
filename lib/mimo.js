/**
 * MiMo HTTP 客户端（宿主进程内直接 fetch，无子进程、不依赖内核包）。
 *
 * 鉴权：小米开放平台同时接受 `Authorization: Bearer <key>` 与 `api-key: <key>`，
 * 两个都带上，按量付费（sk-）与 Token 套餐（tp-）都能用。
 *
 * @module dsh-mimo-vision/mimo
 */
import { SUGGESTED_MODELS } from './config.js'

/** 单次请求的超时（毫秒）。图片理解可能较慢。 */
const REQUEST_TIMEOUT_MS = 180_000
/** `GET /models` 的超时。 */
const MODELS_TIMEOUT_MS = 30_000
/** 错误信息里回显响应体的长度上限。 */
const ERROR_BODY_CHARS = 500

/**
 * 抹掉可能出现在文本里的密钥片段，避免错误信息把密钥带回日志或界面。
 * @param {string} text - 任意文本。
 * @returns {string} 脱敏后的文本。
 */
export function redactSecrets(text) {
  return String(text ?? '').replace(/\b(?:sk|tp)-[A-Za-z0-9_-]{6,}/g, 'sk-***')
}

/**
 * 解析本次调用要用的密钥。
 *
 * 顺序：配置字面量 → 凭据服务（按 apiKeyEnv 引用）→ 启动环境变量同名值。
 * 凭据服务每次调用都重新解析，所以设置页刚保存的密钥下一次发送即生效。
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - 宿主插件上下文。
 * @param {{apiKey?: string, apiKeyEnv?: string}} config - 归一化配置。
 * @returns {Promise<string | undefined>} 可用密钥，或 undefined。
 */
export async function resolveApiKey(ctx, config) {
  const literal = typeof config.apiKey === 'string' ? config.apiKey.trim() : ''
  if (literal.length > 0) return literal
  const ref = typeof config.apiKeyEnv === 'string' && config.apiKeyEnv.trim() ? config.apiKeyEnv.trim() : ''
  if (ref.length === 0) return undefined
  const credentials = ctx.get('credentials')
  if (credentials !== undefined) {
    try {
      const resolved = await credentials.resolve(ref)
      const value = resolved === undefined || resolved === null ? undefined : resolved.value
      if (typeof value === 'string' && value.length > 0) return value
    } catch {
      // 凭据后端不可用时不致命：继续尝试启动环境。
    }
  }
  const envValue = optionalEnv(ref)
  return envValue
}

/**
 * 读一个环境变量。
 * @param {string} key - 变量名。
 * @returns {string | undefined} 非空值。
 */
function optionalEnv(key) {
  try {
    const value = process.env[key]
    return typeof value === 'string' && value.length > 0 ? value : undefined
  } catch {
    return undefined
  }
}

/**
 * 造鉴权头。
 * @param {string} apiKey - 密钥。
 * @returns {Record<string, string>} 请求头。
 */
function authHeaders(apiKey) {
  return { authorization: `Bearer ${apiKey}`, 'api-key': apiKey }
}

/**
 * 把一次失败响应整理成一句人话加原始片段。
 *
 * 400 是最常见的一档，且含义随响应体变化：模型下线、字段不认、参数越界都回 400。
 * 响应体里提到 model 时按「模型不可用」给出可操作指引，而不是笼统的「请求错误」。
 *
 * @param {string} action - 动作描述。
 * @param {Response} response - fetch 响应。
 * @param {string} body - 已读取的响应体文本。
 * @returns {string} 错误信息。
 */
function httpError(action, response, body) {
  const status = response.status
  const trimmed = redactSecrets(body).slice(0, ERROR_BODY_CHARS).trim()
  let hint = ''
  if (status === 401 || status === 403) {
    hint = '密钥无效或没有该模型的权限，请检查「模型密钥」。'
  } else if (status === 404) {
    hint = '接口地址或模型名称不对，请检查「接口地址」与「模型名称」。'
  } else if (status === 400 && /model/i.test(trimmed)) {
    // 模型下线会以 400 返回（实测 v2.5 系列已不可用），这不是用户填错密码。
    hint = `模型名称可能已下线或不可用，请到 设置 → MiMo 视觉 点「测试连接」挑选当前可用的 id（当前可用：${SUGGESTED_MODELS.join(' / ')}）。`
  } else if (status === 400) {
    hint = '请求参数被拒绝，请检查「最大输出 tokens」「温度」是否在允许范围内。'
  } else if (status === 429) {
    hint = '触发限流，稍后重试或降低调用频率。'
  } else if (status >= 500) {
    hint = 'MiMo 服务端错误，稍后重试。'
  }
  const detail = trimmed.length > 0 ? `：${trimmed}` : ''
  return `MiMo ${action}失败（HTTP ${status}）${detail}${hint ? ` ${hint}` : ''}`
}

/**
 * 把「本机超时」与「调用方取消」合成一个信号。
 *
 * `AbortSignal.any` 对非 AbortSignal 入参会直接抛 TypeError —— 所以这里逐个甄别：
 * 只有真正是 AbortSignal 的才参与合成，其余忽略。
 *
 * @param {number} timeoutMs - 本机超时毫秒。
 * @param {AbortSignal | undefined} external - 调用方的取消信号。
 * @returns {AbortSignal} 合成信号。
 */
function composeSignal(timeoutMs, external) {
  const timeout = AbortSignal.timeout(timeoutMs)
  if (!(external instanceof AbortSignal)) return timeout
  return AbortSignal.any([timeout, external])
}

/**
 * 读取接口上的模型列表。
 * @param {{apiKey: string, baseUrl: string}} options - 密钥与接口地址。
 * @returns {Promise<{ok: true, models: Array<{id: string, ownedBy?: string}>} | {ok: false, error: string}>} 结果。
 */
export async function listModels({ apiKey, baseUrl }) {
  try {
    const response = await fetch(`${baseUrl}/models`, {
      headers: authHeaders(apiKey),
      signal: AbortSignal.timeout(MODELS_TIMEOUT_MS),
    })
    const body = await response.text()
    if (!response.ok) return { ok: false, error: httpError('测试连接', response, body) }
    let parsed = null
    try {
      parsed = JSON.parse(body)
    } catch {
      return { ok: false, error: `MiMo 测试连接返回的不是 JSON：${redactSecrets(body).slice(0, ERROR_BODY_CHARS)}` }
    }
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.data) ? parsed.data : []
    const models = list
      .map((item) => ({
        id: String(item?.id ?? '').trim(),
        ...(typeof item?.owned_by === 'string' && item.owned_by.length > 0 ? { ownedBy: item.owned_by } : {}),
      }))
      .filter((item) => item.id.length > 0)
    return { ok: true, models }
  } catch (error) {
    return { ok: false, error: `MiMo 测试连接失败：${redactSecrets(errorMessage(error))}` }
  }
}

/**
 * 归一化任意抛出物为文本。
 * @param {unknown} error - 抛出物。
 * @returns {string} 文本。
 */
function errorMessage(error) {
  if (error instanceof Error) {
    if (error.name === 'TimeoutError') return '请求超时'
    if (error.name === 'AbortError') return '请求已取消'
    return error.message
  }
  return String(error)
}

/**
 * 预算上限（数值上限，不是计费额度）。
 */
const MAX_TOKEN_CEILING = 65536
/** 自动重试时预算翻倍的上限，避免一次请求烧到顶。 */
const RETRY_BUDGET_CAP = 32768

/**
 * 调一次 MiMo 图片理解。
 *
 * v2.6 系列是**推理模型**：不显式关闭推理时，模型会先产出大量
 * `reasoning_content`，与正文共用 `max_completion_tokens` 预算。预算被推理吃完时
 * `finish_reason` 变成 `length`，正文被截断甚至整个为空 —— 而接口仍然回 HTTP 200，
 * 所以只看 `response.ok` 是发现不了的。
 *
 * 因此这里做三件事：
 *   1. 显式声明 `thinking` 开关（关闭时 reasoning 归零，延迟大幅下降）；
 *   2. 读取 `finish_reason`，把截断如实标记成 `truncated`；
 *   3. 截断时自动重试一次 —— 开着推理就先关推理，已关就翻倍预算。
 *
 * `max_completion_tokens` 是当前接口的字段名；少数网关只认旧名 `max_tokens`，
 * 收到对应 400 时自动改名重试一次。
 *
 * @param {object} options - 调用参数。
 * @param {boolean} [options.enableThinking] - 是否让模型展示推理过程。
 * @returns {Promise<{ok: true, description: string, model: string, truncated: boolean, usage: object | null} | {ok: false, error: string}>} 结果。
 */
export async function analyzeImage(options) {
  const {
    baseUrl,
    apiKey,
    model,
    imageUrl,
    prompt,
    systemPrompt,
    maxTokens = 8192,
    temperature = 0.3,
    enableThinking = false,
    signal,
  } = options
  const system = typeof systemPrompt === 'string' && systemPrompt.trim().length > 0
    ? systemPrompt.trim()
    : `你是 MiMo，是小米公司研发的 AI 智能助手，同时是专业的图片分析助手。今天是 ${currentDateText()}。你的知识截止日期是 2024 年 12 月。请仔细观察图片，根据用户要求给出准确、详细、结构化的分析。`

  const messages = [
    { role: 'system', content: system },
    {
      role: 'user',
      content: [
        { type: 'image_url', image_url: { url: imageUrl } },
        { type: 'text', text: typeof prompt === 'string' && prompt.trim().length > 0 ? prompt : '请详细描述这张图片的内容。' },
      ],
    },
  ]

  /**
   * 组装请求体。
   * @param {{thinking: boolean, budget: number}} plan - 本次尝试的策略。
   * @returns {object} 请求体。
   */
  const makeBody = (plan) => {
    /** @type {Record<string, unknown>} */
    const body = {
      model,
      messages,
      max_completion_tokens: plan.budget,
      temperature,
      stream: false,
    }
    // 关闭推理必须显式下发；开启时不下发，让模型走自身默认。
    if (plan.thinking === false) body.thinking = { type: 'disabled' }
    return body
  }

  /**
   * 发一次请求。
   * @param {object} payload - 请求体。
   * @returns {Promise<{response: Response, text: string}>} 响应与正文。
   */
  const send = async (payload) => {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...authHeaders(apiKey) },
      body: JSON.stringify(payload),
      signal: composeSignal(REQUEST_TIMEOUT_MS, signal),
    })
    const text = await response.text()
    return { response, text }
  }

  /**
   * 发一次并在网关不认某些字段时降级重试。
   *
   * - 不认 `max_completion_tokens` → 改 `max_tokens`
   * - 不认 `thinking` → 去掉该字段
   *
   * @param {object} plan - 本次尝试的策略。
   * @returns {Promise<{response: Response, text: string, plan: object}>} 最终响应。
   */
  const sendWithFallback = async (plan) => {
    let payload = makeBody(plan)
    let { response, text } = await send(payload)

    if (response.status === 400 && /max_completion_tokens|unknown field|unrecognized/i.test(text)) {
      const renamed = { ...payload, max_tokens: plan.budget }
      delete renamed.max_completion_tokens
      ;({ response, text } = await send(renamed))
      payload = renamed
    }
    if (response.status === 400 && /thinking/i.test(text)) {
      const bare = { ...payload }
      delete bare.thinking
      ;({ response, text } = await send(bare))
    }
    return { response, text, plan }
  }

  /**
   * 解析一次成功响应。
   * @param {object} parsed - 已解析的 JSON。
   * @param {object} plan - 本次尝试的策略（用于回填 model）。
   * @returns {{description: string, model: string, truncated: boolean, reasoningTokens: number, usage: object | null, finishReason: string}} 结果。
   */
  const readChoice = (parsed, plan) => {
    const choice = Array.isArray(parsed?.choices) ? parsed.choices[0] : undefined
    const content = choice?.message?.content
    const description = typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('')
        : ''
    const finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason : ''
    const reasoningTokens = Number(parsed?.usage?.completion_tokens_details?.reasoning_tokens) || 0
    return {
      description,
      model: typeof parsed?.model === 'string' && parsed.model.length > 0 ? parsed.model : plan.model,
      // 只有 length 才算「被预算截断」；stop 是正常结束。
      truncated: finishReason === 'length',
      reasoningTokens,
      usage: parsed?.usage ?? null,
      finishReason,
    }
  }

  try {
    // ---- 第一次尝试 ----
    let { response, text, plan } = await sendWithFallback({
      thinking: enableThinking === true,
      budget: Math.max(64, Math.min(MAX_TOKEN_CEILING, Number(maxTokens) || 8192)),
      model,
    })
    if (!response.ok) return { ok: false, error: httpError('识别图片', response, text) }

    let parsed = null
    try {
      parsed = JSON.parse(text)
    } catch {
      return { ok: false, error: `MiMo 返回的不是 JSON：${redactSecrets(text).slice(0, ERROR_BODY_CHARS)}` }
    }
    let outcome = readChoice(parsed, plan)

    // ---- 截断则自动重试一次 ----
    //
    // 两种情形：开着推理 → 先关掉（推理是预算黑洞）；已关推理 → 预算翻倍。
    // 只重试一次，避免在服务端持续异常时反复烧钱。
    if (outcome.truncated) {
      const retryPlan = plan.thinking
        ? { thinking: false, budget: plan.budget, model }
        : { thinking: false, budget: Math.min(RETRY_BUDGET_CAP, plan.budget * 2), model }

      const retry = await sendWithFallback(retryPlan)
      if (retry.response.ok) {
        try {
          const retryParsed = JSON.parse(retry.text)
          const retryOutcome = readChoice(retryParsed, retryPlan)
          // 只有确实拿到内容才采用重试结果，否则保留第一次的（可能带部分正文）。
          if (retryOutcome.description.trim().length > 0) {
            parsed = retryParsed
            outcome = retryOutcome
            plan = retryPlan
          }
        } catch {
          // 重试响应坏了就保留第一次的结果，不把成功降级成失败。
        }
      }
    }

    // ---- 收尾判定 ----
    if (outcome.description.trim().length === 0) {
      if (outcome.truncated) {
        const why = outcome.reasoningTokens > 0
          ? `推理过程耗尽了 token 预算（reasoning ${outcome.reasoningTokens} tokens）`
          : `输出被 token 预算截断（上限 ${plan.budget}）`
        return {
          ok: false,
          error: `MiMo ${why}，正文为空。已自动重试仍失败 —— 请在 设置 → MiMo 视觉 里调高「最大输出 tokens」，或确认「启用推理」处于关闭状态。`,
        }
      }
      return { ok: false, error: 'MiMo 返回了空的识别结果' }
    }

    return {
      ok: true,
      description: outcome.description,
      model: outcome.model,
      truncated: outcome.truncated,
      usage: outcome.usage,
    }
  } catch (error) {
    if (signal !== undefined && signal.aborted) throw error
    return { ok: false, error: `MiMo 识别图片失败：${redactSecrets(errorMessage(error))}` }
  }
}

/**
 * 当前日期的人读文本，用于内置系统提示词。
 * @returns {string} 例如「2026年2月14日」。
 */
function currentDateText() {
  const now = new Date()
  return `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日`
}

/**
 * 把浏览器传来的图片负载解成字节数，用于体积校验。
 * @param {{mediaType?: string, data?: string}} image - 负载。
 * @returns {{mediaType: string, bytes: number} | {error: string}} 结果。
 */
export function measureBrowserImage(image) {
  const mediaType = String(image?.mediaType ?? '').trim().toLowerCase()
  const data = String(image?.data ?? '')
  if (!/^image\/[a-z0-9.+-]+$/.test(mediaType)) return { error: `不支持的图片类型：${mediaType || '(空)'}` }
  if (data.length === 0) return { error: '图片数据为空' }
  if (!/^[A-Za-z0-9+/=\r\n]+$/.test(data)) return { error: '图片数据不是合法 base64' }
  return { mediaType, bytes: Math.floor((data.replace(/[\r\n]/g, '').length * 3) / 4) }
}
