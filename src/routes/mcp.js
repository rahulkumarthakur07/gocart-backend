// The address AI apps connect to, and the sign-in they use (OAuth 2.1 with PKCE). The owner
// chooses what an app may do on the storefront's /connect-ai page, see vendor-mcp.js.
import express, { Router } from 'express'
import { asyncHandler, AppError } from '../lib/http.js'
import { limitIp } from '../lib/limits.js'
import { apiUrl, siteUrl } from '../lib/site-url.js'
import { prisma } from '../lib/prisma.js'
import { readBearerToken } from '../lib/auth.js'
import { allowsRedirect, loadClient, registerClient } from '../lib/mcp/clients.js'
import { exchangeCode, findConnection, refresh, revokeToken, TokenError } from '../lib/mcp/connections.js'
import { MCP_SCOPES } from '../lib/mcp/scopes.js'
import { answerMcp } from '../lib/mcp/server.js'

const router = Router()
const REQUEST_LIFETIME = 10 * 60 * 1000

const resource = () => apiUrl('/mcp')

// ---- What the app reads first

const protectedResource = (_req, res) =>
  res.json({ resource: resource(), authorization_servers: [apiUrl()], scopes_supported: MCP_SCOPES, bearer_methods_supported: ['header'], resource_name: 'Yetiwize store' })
router.get('/.well-known/oauth-protected-resource/mcp', protectedResource)
router.get('/.well-known/oauth-protected-resource', protectedResource)

router.get('/.well-known/oauth-authorization-server', (_req, res) => {
  res.json({
    issuer: apiUrl(),
    authorization_endpoint: apiUrl('/oauth/authorize'),
    token_endpoint: apiUrl('/oauth/token'),
    revocation_endpoint: apiUrl('/oauth/revoke'),
    scopes_supported: MCP_SCOPES,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    registration_endpoint: apiUrl('/oauth/register'),
  })
})

// Apps that are not Claude or ChatGPT sign themselves up. No secret is returned.
router.post(
  '/oauth/register',
  express.json({ limit: '20kb' }),
  asyncHandler(async (req, res) => {
    await new Promise((resolve, reject) => limitIp('mcp-register', 20, 10)(req, res, (error) => (error ? reject(error) : resolve())))
    res.status(201).json(await registerClient(req.body ?? {}))
  }),
)

// ---- Sign-in

// Shown instead of a redirect: an address that was not checked must not be opened.
function errorPage(res, status, text) {
  const safe = text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
  res.status(status).set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'").type('html').send(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Could not connect - Yetiwize</title><body style="font-family: Arial, sans-serif; color: #334155; max-width: 480px; margin: 15vh auto; padding: 0 24px;"><h1 style="font-size: 22px;">Could not connect this app</h1><p>${safe}</p></body></html>`,
  )
}

export function redirectWith(redirectUri, params) {
  const url = new URL(redirectUri)
  for (const [name, value] of Object.entries({ ...params, iss: apiUrl() })) if (value != null) url.searchParams.set(name, value)
  return url.href
}

const single = (value) => (typeof value === 'string' && value ? value : undefined)

router.get('/oauth/authorize', async (req, res, next) => {
  res.set('Cache-Control', 'no-store')
  const query = Object.fromEntries(Object.entries(req.query).map(([name, value]) => [name, single(value)]))
  try {
    await new Promise((resolve, reject) => limitIp('mcp-authorize', 60, 10)(req, res, (error) => (error ? reject(error) : resolve())))
    if (!query.client_id || !query.redirect_uri) throw new AppError(400, 'The app sent an incomplete request.')
    const client = await loadClient(query.client_id)
    if (!allowsRedirect(client, query.redirect_uri)) throw new AppError(400, 'The app asked to return to an address that is not its own.')

    const fail = (error, description) => res.redirect(302, redirectWith(query.redirect_uri, { error, error_description: description, state: query.state }))
    if (query.response_type !== 'code') return fail('unsupported_response_type', 'Only code is supported')
    if (query.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(query.code_challenge || '')) return fail('invalid_request', 'PKCE with S256 is required')
    if (query.resource && query.resource.replace(/\/$/, '') !== resource()) return fail('invalid_target', 'Unknown resource')
    if ((query.state?.length ?? 0) > 4000) return fail('invalid_request', 'state is too long')

    await prisma.mcpAuthRequest.deleteMany({ where: { expiresAt: { lt: new Date() } } })
    const { id } = await prisma.mcpAuthRequest.create({
      data: {
        clientId: client.clientId,
        clientName: client.name,
        redirectUri: query.redirect_uri,
        state: query.state ?? null,
        challenge: query.code_challenge,
        expiresAt: new Date(Date.now() + REQUEST_LIFETIME),
      },
    })
    res.redirect(302, siteUrl(`/connect-ai?request=${id}`))
  } catch (error) {
    if (!(error instanceof AppError)) return next(error)
    errorPage(res, error.status, error.message)
  }
})

const form = express.urlencoded({ extended: false, limit: '20kb' })
const tokenError = (res, error, description) => res.status(400).json({ error, error_description: description })

router.post(
  '/oauth/token',
  form,
  asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const body = Object.fromEntries(Object.entries(req.body ?? {}).map(([name, value]) => [name, single(value)]))
    if (body.resource && body.resource.replace(/\/$/, '') !== resource()) return tokenError(res, 'invalid_target', 'Unknown resource')
    if (!body.client_id) return tokenError(res, 'invalid_request', 'client_id is required')
    try {
      if (body.grant_type === 'authorization_code') {
        return res.json(await exchangeCode({ code: body.code, clientId: body.client_id, redirectUri: body.redirect_uri, verifier: body.code_verifier }))
      }
      if (body.grant_type === 'refresh_token') return res.json(await refresh({ token: body.refresh_token, clientId: body.client_id }))
    } catch (error) {
      if (!(error instanceof TokenError)) throw error
      return tokenError(res, 'invalid_grant', 'This sign-in is no longer valid. Connect again.')
    }
    tokenError(res, 'unsupported_grant_type', 'Use authorization_code or refresh_token')
  }),
)

// Always 200, so that nobody can find out which tokens exist.
router.post(
  '/oauth/revoke',
  form,
  asyncHandler(async (req, res) => {
    await revokeToken(single(req.body?.token))
    res.json({})
  }),
)

// ---- The tools

router.all(
  '/mcp',
  asyncHandler(async (req, res) => {
    const token = readBearerToken(req)
    const connection = token && (await findConnection(token))
    if (!connection) {
      const parts = [`resource_metadata="${apiUrl('/.well-known/oauth-protected-resource/mcp')}"`, `scope="${MCP_SCOPES.join(' ')}"`]
      if (token) parts.unshift('error="invalid_token"', 'error_description="Connect again"')
      return res
        .status(401)
        .set({ 'WWW-Authenticate': `Bearer ${parts.join(', ')}`, 'Access-Control-Expose-Headers': 'WWW-Authenticate' })
        .json({ error: token ? 'invalid_token' : 'unauthorized', error_description: 'Connect this app to a Yetiwize store first' })
    }
    await answerMcp(req, res, token, connection)
  }),
)

export default router
