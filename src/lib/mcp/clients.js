// The AI apps that can sign in. Claude and ChatGPT identify themselves with a document on their
// own site. Any other app can register itself: it gets an id, never a secret, and signs in with
// PKCE. Only documents of known sites are read, so nobody can make this server open an address
// of their choice.
import { AppError } from '../http.js'
import { prisma } from '../prisma.js'
import { text } from '../validate.js'

const DEFAULT_HOSTS = 'claude.ai,claude.com,chatgpt.com'
const MAX_BYTES = 64 * 1024
const TIMEOUT = 5000
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]']

const allowedHosts = () => (process.env.MCP_CLIENT_HOSTS || DEFAULT_HOSTS).split(',').map((host) => host.trim().toLowerCase()).filter(Boolean)

function parseUrl(value) {
  try {
    return new URL(String(value))
  } catch {
    return null
  }
}

async function readDocument(url) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT), headers: { Accept: 'application/json' } })
  if (!response.ok) throw new Error(`status ${response.status}`)
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > MAX_BYTES) throw new Error('too large')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export const isLoopback = (uri) => LOOPBACK.includes(parseUrl(uri)?.hostname)

// A redirect an app may ask for: https, or http on this computer.
export function allowedRedirect(uri) {
  const url = parseUrl(uri)
  if (!url || url.username || url.password || url.hash) return false
  if (url.protocol === 'https:' && url.hostname) return true
  return url.protocol === 'http:' && isLoopback(uri)
}

export const clientSite = (clientId, redirectUri) => parseUrl(clientId)?.hostname || parseUrl(redirectUri)?.hostname || 'registered app'

async function loadKnownClient(clientId) {
  const url = parseUrl(clientId)
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password || url.hash || url.pathname === '/' || !allowedHosts().includes(url.hostname)) {
    return null
  }
  let document
  try {
    document = await readDocument(url.href)
  } catch (error) {
    console.error('[Yetiwize MCP] client document of', url.hostname, error.message)
    throw new AppError(502, 'We could not check this app. Try again in a moment.')
  }
  const redirectUris = Array.isArray(document?.redirect_uris) ? document.redirect_uris.filter((uri) => typeof uri === 'string') : []
  if (document?.client_id !== clientId || !redirectUris.length) throw new AppError(400, 'This app is not set up correctly')
  const name = String(document.client_name || url.hostname).replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, 60)
  return { clientId, name: name || url.hostname, redirectUris }
}

// { clientId, name, redirectUris }
export async function loadClient(clientId) {
  const known = await loadKnownClient(clientId)
  if (known) return known
  const registered = typeof clientId === 'string' && (await prisma.mcpOAuthClient.findUnique({ where: { id: clientId } }))
  if (!registered) throw new AppError(400, 'This app cannot sign in to Yetiwize. Add the Yetiwize address in the app and press Connect. There is no secret key or callback URL to type.')
  const redirectUris = Array.isArray(registered.redirectUris) ? registered.redirectUris.filter((uri) => typeof uri === 'string') : []
  if (!redirectUris.length) throw new AppError(400, 'This app is not set up correctly')
  return { clientId: registered.id, name: registered.name, redirectUris }
}

// Public client registration. The app sends its name and where users go back to.
export async function registerClient(body) {
  const name = text(body?.client_name, 'App name', 60)
  const redirectUris = Array.isArray(body?.redirect_uris) ? [...new Set(body.redirect_uris.map((uri) => String(uri)))] : []
  if (!redirectUris.length || redirectUris.length > 10 || redirectUris.some((uri) => !allowedRedirect(uri))) {
    throw new AppError(400, 'redirect_uris must be https addresses, or http on this computer')
  }
  if (body?.token_endpoint_auth_method && body.token_endpoint_auth_method !== 'none') {
    throw new AppError(400, 'This sign-in uses no secret. Leave token_endpoint_auth_method as none.')
  }
  const client = await prisma.mcpOAuthClient.create({ data: { name, redirectUris } })
  return {
    client_id: client.id,
    client_id_issued_at: Math.floor(client.createdAt.getTime() / 1000),
    client_name: client.name,
    redirect_uris: redirectUris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  }
}

// The address must be one of the app's own. An app on the owner's computer listens on any port.
export function allowsRedirect(client, uri) {
  if (client.redirectUris.includes(uri)) return true
  const wanted = parseUrl(uri)
  if (!wanted || wanted.protocol !== 'http:' || !isLoopback(uri) || wanted.username || wanted.password || wanted.hash) return false
  return client.redirectUris.map(parseUrl).some((known) =>
    known?.protocol === 'http:' && known.hostname === wanted.hostname && known.pathname === wanted.pathname && known.search === wanted.search)
}
