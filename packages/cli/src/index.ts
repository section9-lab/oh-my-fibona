/** oh-my-fibona — the terminal app, importable for embedding. */
export { FibonaApp } from './ui/app.js'
export type { AppOptions } from './ui/app.js'
export { createCatalog, availableModels, resolveModelSpec, pickDefaultModel, modelLabel } from './models.js'
export { loadConfig, saveConfig, fibonaHome } from './config.js'
export { SessionStore, readProjectBootstrap } from './session/store.js'
