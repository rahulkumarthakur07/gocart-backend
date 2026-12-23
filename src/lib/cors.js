function normalizeOrigin(value) {
  return String(value || '').trim().replace(/\/$/, '')
}

function expandOrigin(origin) {
  const allowed = new Set()
  if (!origin) return allowed
  allowed.add(origin)
  try {
    const url = new URL(origin)
    const host = url.hostname
    if (host === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return allowed
    const port = url.port ? `:${url.port}` : ''
    if (host.startsWith('www.')) {
      allowed.add(`${url.protocol}//${host.slice(4)}${port}`)
    } else if (host.includes('.')) {
      allowed.add(`${url.protocol}//www.${host}${port}`)
    }
  } catch {
    // Keep the raw origin if it is not a URL.
  }
  return allowed
}

export function corsOriginOption(corsOriginEnv = process.env.CORS_ORIGIN) {
  if (!corsOriginEnv?.trim()) return true
  const allowed = new Set()
  for (const part of corsOriginEnv.split(',')) {
    for (const origin of expandOrigin(normalizeOrigin(part))) allowed.add(origin)
  }
  return (origin, callback) => {
    if (!origin) return callback(null, true)
    callback(null, allowed.has(normalizeOrigin(origin)))
  }
}
