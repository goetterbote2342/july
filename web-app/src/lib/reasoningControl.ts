import { getProviderApiType, isPredefinedRemoteProvider } from './providerCaps'
import { isThinkingBudgetLevelKey } from './thinkingBudget'

export type ChatTemplateKwargs = Record<string, boolean | number | string>

type ReasoningLevel = NonNullable<ModelReasoningControl['levels']>[number]

/** Every level a model can list, least reasoning first. */
export const REASONING_LEVELS: readonly ReasoningLevel[] = [
  'off',
  'low',
  'medium',
  'high',
  'xhigh',
]

/** Levels a `reasoning_effort` model accepts when it lists none. */
const DEFAULT_EFFORT_LEVELS: ReasoningLevel[] = ['low', 'medium', 'high']

/**
 * How families with a documented control are told to think, by model id.
 * Unknown families get none, like `getComposerEffortChoices`: the user names
 * the control in the model's settings.
 *
 * - Qwen4 takes `reasoning_effort` and rejects `medium` (its chat encoder
 *   lists off, low, high and xhigh).
 * - Qwen3 and Qwen3.5 templates read `enable_thinking`.
 * - gpt-oss takes `reasoning_effort` low/medium/high and always reasons.
 * - DeepSeek V3.1 and V3.2 templates read `thinking`.
 */
export function defaultReasoningControl(
  modelId: string
): ModelReasoningControl | undefined {
  const id = modelId.toLowerCase()
  if (/qwen-?4/.test(id)) {
    return { wire: 'reasoning_effort', levels: ['off', 'low', 'high', 'xhigh'] }
  }
  if (/qwen-?3/.test(id)) return { wire: 'enable_thinking' }
  if (/gpt-oss/.test(id)) {
    return { wire: 'reasoning_effort', levels: ['low', 'medium', 'high'] }
  }
  if (/deepseek-v3\.[12]/.test(id)) return { wire: 'thinking' }
  return undefined
}

/**
 * Whether reasoning reaches this provider as request-body fields: a custom
 * OpenAI-compatible server. Built-in cloud providers take it as the AI SDK's
 * `providerOptions` (`lib/reasoningProviderOptions`), and llama.cpp as its
 * own template kwargs and budget.
 */
export function takesReasoningInBody(
  provider: Pick<ProviderObject, 'provider' | 'api_type'>
): boolean {
  if (provider.provider === 'llamacpp' || provider.provider === 'mlx') {
    return false
  }
  return (
    !isPredefinedRemoteProvider(provider.provider) &&
    getProviderApiType(provider) === 'openai'
  )
}

/** The model's own control, else its family's. */
export function resolveReasoningControl(
  model: Pick<Model, 'id' | 'reasoning_control'> | null | undefined
): ModelReasoningControl | undefined {
  if (!model) return undefined
  const control = model.reasoning_control ?? defaultReasoningControl(model.id)
  return control?.wire === 'none' ? undefined : control
}

/**
 * The levels a `reasoning_effort` model accepts, in `REASONING_LEVELS` order.
 */
export function effortLevels(control: ModelReasoningControl): ReasoningLevel[] {
  const listed = control.levels?.length ? control.levels : DEFAULT_EFFORT_LEVELS
  return REASONING_LEVELS.filter((level) => listed.includes(level))
}

export interface ComposerEffortChoice {
  value: string
  /** English fallback; the picker renders the translated label for `value`. */
  label: string
}

/** Only offer values that the current transport can encode. Unknown families
 * intentionally have no effort control; sampler capabilities are not evidence
 * of reasoning support. Model-supplied option metadata narrows the known set. */
export function supportsLocalReasoning(model: Model | null): boolean {
  return !!model && (
    !!model.capabilities?.includes('reasoning') ||
    !!model.template_kwargs?.some((kwarg) => kwarg.name === 'enable_thinking') ||
    !!model.settings?.reasoning
  )
}

export function getComposerEffortChoices(
  providerId: string,
  model: Model | null,
  provider: Pick<ProviderObject, 'provider' | 'api_type'> = { provider: providerId }
): {
  settingKey: 'thinking_budget_tokens' | 'reasoning'
  choices: ComposerEffortChoice[]
} | undefined {
  if (!model) return undefined
  const id = model.id.toLowerCase()
  const customControl = takesReasoningInBody(provider) ? resolveReasoningControl(model) : undefined
  let settingKey: 'thinking_budget_tokens' | 'reasoning' = 'reasoning'
  let values: string[]
  if (providerId === 'openai') {
    if (!/^(o[134](?:-|$)|gpt-5(?:[.-]|$))/.test(id)) return undefined
    settingKey = 'thinking_budget_tokens'
    // Pro variants do not accept low/medium; o1-mini predates effort controls.
    if (/^o1-(mini|preview)/.test(id) || /-chat(?:-|$)/.test(id)) return undefined
    values = /-pro(?:-|$)/.test(id) ? ['high'] : ['low', 'medium', 'high']
    if (/^gpt-5\.[2-9](?:-|$)|^gpt-5\.1-codex-max(?:-|$)/.test(id)) values.push('xhigh')
  } else if (providerId === 'llamacpp' && supportsLocalReasoning(model)) {
    settingKey = 'thinking_budget_tokens'
    values = ['low', 'medium', 'high', 'xhigh', 'unlimited']
  } else if (
    ((providerId === 'google' || providerId === 'gemini') && /^gemini-2\.5-(?:flash|pro)/.test(id)) ||
    (providerId === 'anthropic' && /(?:sonnet|opus|haiku)-(?:4|[5-9])|3-7-sonnet/.test(id))
  ) {
    // Gemini 2.5 Pro always thinks and rejects a zero thinking budget.
    // Gemini 3 uses a different thinking-level API: do not imply support via
    // the older budget mapping used by buildReasoningProviderOptions.
    values = /^gemini-2\.5-pro/.test(id) ? ['auto', 'on'] : ['auto', 'on', 'off']
  } else if (customControl) {
    // A custom server: the levels its model accepts, or on/off for a model
    // whose template only toggles thinking (see lib/reasoningControl).
    const control = customControl
    if (control.wire === 'reasoning_effort') {
      settingKey = 'thinking_budget_tokens'
      values = effortLevels(control)
    } else values = ['on', 'off']
  } else return undefined
  const options = model.settings?.[settingKey]?.controller_props?.options
  if (options?.length) values = values.filter((v) => options.some((o) => o.value === v))
  if (!values.length) return undefined
  return {
    settingKey,
    choices: values.map((value) => ({
      value,
      label: value === 'xhigh' ? 'XHigh' : value[0].toUpperCase() + value.slice(1),
    })),
  }
}

/**
 * The accepted level closest to `level`, the higher one on a tie, so a level
 * the model does not list still reaches it instead of a 400. Never `off`: a
 * request to think keeps the model thinking.
 */
export function nearestReasoningLevel(
  level: ReasoningLevel,
  accepted: readonly ReasoningLevel[]
): ReasoningLevel | undefined {
  const thinking = accepted.filter((l) => l !== 'off')
  if (level === 'off') return accepted.includes('off') ? 'off' : undefined
  const rank = REASONING_LEVELS.indexOf(level)
  let best: ReasoningLevel | undefined
  for (const candidate of thinking) {
    const distance = Math.abs(REASONING_LEVELS.indexOf(candidate) - rank)
    const bestDistance =
      best === undefined
        ? Infinity
        : Math.abs(REASONING_LEVELS.indexOf(best) - rank)
    if (distance <= bestDistance) best = candidate
  }
  return best
}

/**
 * Merge one template kwarg over the user's own, keeping only the scalar values
 * a server can parse. The reasoning control always wins over a user-supplied
 * value of the same key.
 */
export function mergeChatTemplateKwargs(
  userKwargs: unknown,
  key: string,
  value: boolean | undefined
): ChatTemplateKwargs {
  const kwargs: ChatTemplateKwargs = {}
  if (userKwargs && typeof userKwargs === 'object') {
    for (const [k, v] of Object.entries(userKwargs)) {
      if (k === key) continue
      const t = typeof v
      if (t === 'boolean' || t === 'number' || t === 'string') {
        kwargs[k] = v as boolean | number | string
      }
    }
  }
  if (value !== undefined) kwargs[key] = value
  return kwargs
}

/**
 * Request-body fields that tell a custom OpenAI-compatible server how much to
 * think, from the model's shared reasoning settings: `reasoning` (on/off/auto)
 * and the level in `thinking_budget_tokens`. Nothing when the model has no
 * control or the user left reasoning at its default, so the server decides.
 *
 * Off goes out as `reasoning_effort: "none"`, the value the OpenAI API and
 * vLLM read as no reasoning, and only to a model that lists `off`.
 */
export function buildCustomReasoningParams(
  model: Model | null | undefined,
  userKwargs?: unknown
): { reasoning_effort?: string; chat_template_kwargs?: ChatTemplateKwargs } {
  const control = resolveReasoningControl(model)
  if (!control) return {}
  const reasoning = model?.settings?.reasoning?.controller_props?.value
  const rawLevel = model?.settings?.thinking_budget_tokens?.controller_props?.value
  const off = reasoning === 'off' || rawLevel === 'off'
  const level =
    isThinkingBudgetLevelKey(rawLevel) && rawLevel !== 'unlimited'
      ? rawLevel
      : undefined

  if (control.wire === 'reasoning_effort') {
    const effort = off
      ? nearestReasoningLevel('off', effortLevels(control))
      : level && nearestReasoningLevel(level, effortLevels(control))
    if (!effort) return {}
    return { reasoning_effort: effort === 'off' ? 'none' : effort }
  }

  const enabled = off ? false : reasoning === 'on' || level ? true : undefined
  if (enabled === undefined) return {}
  return {
    chat_template_kwargs: mergeChatTemplateKwargs(
      userKwargs,
      control.wire,
      enabled
    ),
  }
}

/**
 * The model with an assistant's Reasoning level applied over its own
 * reasoning settings, so every provider's mapping (cloud `providerOptions`,
 * llama.cpp, custom servers) reads one choice. The level is limited to the
 * choices the composer offers for that model and provider; a level the model
 * does not accept goes out as its closest one. Undefined, or a model and
 * provider with no reasoning choice, leaves the model as is: the assistant
 * follows the model.
 */
export function withReasoningLevel(
  model: Model | null,
  level: unknown,
  providerId: string,
  provider: Pick<ProviderObject, 'provider' | 'api_type'> = { provider: providerId }
): Model | null {
  if (!model || typeof level !== 'string') return model
  if (level !== 'off' && !isThinkingBudgetLevelKey(level)) return model
  const effort = getComposerEffortChoices(providerId, model, provider)
  if (!effort) return model
  const values = effort.choices.map((choice) => choice.value)
  const thinking = values.filter(
    (value): value is ReasoningLevel =>
      value !== 'off' && REASONING_LEVELS.includes(value as ReasoningLevel)
  )
  let chosen: string | undefined
  if (values.includes(level)) chosen = level
  else if (effort.settingKey === 'reasoning') {
    // Binary/auto choices: any thinking level is "on"; off only where offered.
    chosen = level === 'off' && values.includes('off')
      ? 'off'
      : values.includes('on')
        ? 'on'
        : values.includes('auto')
          ? 'auto'
          : undefined
  } else if (level === 'off') {
    if (providerId === 'llamacpp') chosen = 'off'
    else chosen = thinking[0]
  } else if (thinking.length) {
    chosen = REASONING_LEVELS.includes(level as ReasoningLevel)
      ? nearestReasoningLevel(level as ReasoningLevel, thinking)
      : thinking[thinking.length - 1] // unlimited: the highest accepted level
  }
  if (!chosen) return model
  const setting = (
    key: 'reasoning' | 'thinking_budget_tokens',
    value: string
  ): ProviderSetting => ({
    key,
    title: model.settings?.[key]?.title ?? 'Reasoning effort',
    description: model.settings?.[key]?.description ?? '',
    controller_type: model.settings?.[key]?.controller_type ?? 'dropdown',
    controller_props: { ...model.settings?.[key]?.controller_props, value },
  })
  const settings = { ...model.settings }
  if (effort.settingKey === 'reasoning') {
    settings.reasoning = setting('reasoning', chosen)
    if (level !== 'off' && isThinkingBudgetLevelKey(level)) {
      settings.thinking_budget_tokens = setting('thinking_budget_tokens', level)
    } else delete settings.thinking_budget_tokens
  } else if (chosen === 'off') {
    // llama.cpp switches thinking off through its reasoning setting.
    settings.reasoning = setting('reasoning', 'off')
    delete settings.thinking_budget_tokens
  } else {
    settings.thinking_budget_tokens = setting('thinking_budget_tokens', chosen)
    settings.reasoning = setting('reasoning', 'on')
  }
  return { ...model, settings }
}
