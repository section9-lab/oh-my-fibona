/**
 * Model<Api> catalog and selection.
 *
 * pi-ai owns the providers, model metadata, auth resolution and streaming. This
 * module only builds the catalog, exposes "what can this machine actually use",
 * and picks a sensible default.
 */

import type { Api, Model, Models } from '@earendil-works/pi-ai'
import { createModels } from '@earendil-works/pi-ai'
import { builtinProviders } from '@earendil-works/pi-ai/providers/all'
import { JsonAuthStore } from './auth.js'
import { authPath, piAuthPath } from './config.js'

export interface Catalog {
  models: Models
  auth: JsonAuthStore
}

export function createCatalog(): Catalog {
  const auth = new JsonAuthStore(authPath(), piAuthPath())
  const models = createModels({ credentials: auth })
  for (const provider of builtinProviders()) models.setProvider(provider)
  return { models, auth }
}

export async function availableModels(catalog: Catalog): Promise<Model<Api>[]> {
  try {
    return [...(await catalog.models.getAvailable())]
  } catch {
    return []
  }
}

/** `provider/model`, or a bare model id resolved across providers. */
export function resolveModelSpec(catalog: Catalog, spec: string): Model<Api> | undefined {
  const trimmed = spec.trim()
  if (!trimmed) return undefined
  const slash = trimmed.indexOf('/')
  if (slash > 0) {
    const provider = trimmed.slice(0, slash)
    const id = trimmed.slice(slash + 1)
    return catalog.models.getModel(provider, id)
  }
  const all = catalog.models.getModels()
  const exact = all.find((model) => model.id === trimmed)
  if (exact) return exact
  const lowered = trimmed.toLowerCase()
  return all.find((model) => model.id.toLowerCase() === lowered)
}

const PROVIDER_ORDER = [
  'anthropic',
  'openai',
  'openai-codex',
  'google',
  'xai',
  'moonshotai',
  'kimi-coding',
  'deepseek',
  'mistral',
  'openrouter',
  'groq',
  'cerebras',
  'together',
  'fireworks',
  'github-copilot',
  'opencode-go',
  'vercel-ai-gateway',
  'amazon-bedrock',
  'google-vertex',
]

const LOW_TIER = /(mini|haiku|flash-lite|nano|small|tiny|embed|whisper|tts|image|realtime)/i

function providerRank(provider: string): number {
  const index = PROVIDER_ORDER.indexOf(provider)
  return index === -1 ? PROVIDER_ORDER.length : index
}

/** First available model, preferring a provider order and skipping small tiers. */
export function pickDefaultModel(available: readonly Model<Api>[]): Model<Api> | undefined {
  if (available.length === 0) return undefined
  const providers = [...new Set(available.map((model) => model.provider))].sort(
    (a, b) => providerRank(a) - providerRank(b),
  )
  for (const provider of providers) {
    const list = available.filter((model) => model.provider === provider)
    const flagship = list.find((model) => !LOW_TIER.test(model.id))
    if (flagship) return flagship
    if (list[0]) return list[0]
  }
  return available[0]
}

export function modelLabel(model: Model<Api>): string {
  return `${model.provider}/${model.id}`
}

export function modelName(model: Model<Api>): string {
  return model.name || model.id
}

/** Providers sorted for display, with their models (already filtered by auth). */
export function groupByProvider(available: readonly Model<Api>[]): Array<{ provider: string; models: Model<Api>[] }> {
  const map = new Map<string, Model<Api>[]>()
  for (const model of available) {
    const list = map.get(model.provider)
    if (list) list.push(model)
    else map.set(model.provider, [model])
  }
  return [...map.entries()]
    .sort(([a], [b]) => providerRank(a) - providerRank(b) || a.localeCompare(b))
    .map(([provider, models]) => ({ provider, models }))
}

/** The env vars pi-ai reads when no credential file exists, for the setup hint. */
export const PROVIDER_ENV_HINTS: Record<string, string> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  google: 'GEMINI_API_KEY or GOOGLE_GENERATIVE_AI_API_KEY',
  xai: 'XAI_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY',
  mistral: 'MISTRAL_API_KEY',
  groq: 'GROQ_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  together: 'TOGETHER_API_KEY',
  fireworks: 'FIREWORKS_API_KEY',
  cerebras: 'CEREBRAS_API_KEY',
  moonshotai: 'MOONSHOT_API_KEY',
  opencode: 'OPENCODE_API_KEY',
}
