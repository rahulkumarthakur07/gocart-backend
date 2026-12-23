import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const VERSION_FILE = join(ROOT, 'version.json')

export function getVersion() {
  try {
    const parsed = JSON.parse(readFileSync(VERSION_FILE, 'utf8'))
    const build = Number(parsed.build)
    return {
      name: 'Yetiwize API',
      version: String(parsed.version ?? `0.2.${build || 0}`),
      build: Number.isFinite(build) ? build : 0,
      sha: parsed.sha ? String(parsed.sha) : null,
      deployedAt: parsed.deployedAt ? String(parsed.deployedAt) : null,
    }
  } catch {
    return {
      name: 'Yetiwize API',
      version: 'dev',
      build: 0,
      sha: null,
      deployedAt: null,
    }
  }
}
