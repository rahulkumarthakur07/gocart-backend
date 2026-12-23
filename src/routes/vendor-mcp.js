// AI apps of a store: what is connected, what each may do, and what they did.
import { prisma } from '../lib/prisma.js'
import { AppError, asyncHandler } from '../lib/http.js'
import { has, sendList, yesNo } from '../lib/lists.js'
import { clientSite, isLoopback } from '../lib/mcp/clients.js'
import { activeConnections, createCode, createKey, disconnect } from '../lib/mcp/connections.js'
import { mcpEnabled, mcpLimits, mcpUsage } from '../lib/mcp/quota.js'
import { MCP_SCOPES, parseScopes } from '../lib/mcp/scopes.js'
import { apiUrl } from '../lib/site-url.js'
import { ownerOnly } from '../lib/staff.js'
import { text } from '../lib/validate.js'
import { redirectWith } from './mcp.js'

const serialize = ({ id, name, clientId, scopes, createdAt, lastUsedAt }, paused = false) => ({
  id,
  name,
  // An app can call itself anything, so its site is shown too. Null for an access key.
  site: clientId ? clientSite(clientId) : null,
  scopes,
  createdAt,
  lastUsedAt,
  paused,
})

// What the plan or an admin allows, for the pages that offer the choice.
async function access(storeId) {
  const { plan, ...limits } = await mcpLimits(storeId)
  return { ...limits, plan: { id: plan.id, name: plan.name }, salesReports: plan.salesReports, scopes: MCP_SCOPES }
}

async function openRequest(id) {
  const request = await prisma.mcpAuthRequest.findUnique({ where: { id: String(id) } })
  if (!request || request.expiresAt <= new Date()) throw new AppError(404, 'This request has expired. Start again in your AI app.')
  return request
}

export function addMcpRoutes(router) {
  router.get(
    '/mcp',
    ownerOnly,
    asyncHandler(async (req, res) => {
      const [limits, usage, connections, enabled] = await Promise.all([access(req.store.id), mcpUsage(req.store.id), activeConnections(req.store.id), mcpEnabled()])
      res.json({
        ...limits,
        enabled,
        url: apiUrl('/mcp'),
        usage,
        connected: connections.map((connection, index) => serialize(connection, index >= limits.connections)),
      })
    }),
  )

  router.get(
    '/mcp/calls',
    ownerOnly,
    asyncHandler(async (req, res) => {
      await sendList(req, res, {
        model: 'mcpCall',
        args: { select: { id: true, tool: true, isWrite: true, ok: true, targetId: true, summary: true, createdAt: true, connection: { select: { name: true } } } },
        where: { storeId: req.store.id },
        search: (q) => [{ summary: has(q) }, { tool: has(q) }, { connection: { name: has(q) } }],
        filters: { writes: yesNo({ isWrite: true }, { isWrite: false }), ok: yesNo({ ok: true }, { ok: false }) },
        dates: 'createdAt',
        sorts: { created: () => [] },
        sort: ['created', 'desc'],
      })
    }),
  )

  // An access key, for apps that cannot sign in. It is in this answer and never again.
  router.post(
    '/mcp/keys',
    ownerOnly,
    asyncHandler(async (req, res) => {
      const { connection, key } = await createKey(req.store, { name: text(req.body.name, 'Name', 60), scopes: parseScopes(req.body.scopes) })
      res.status(201).json({ ...serialize(connection), key })
    }),
  )

  // Applies from the app's next call.
  router.patch(
    '/mcp/connections/:id',
    ownerOnly,
    asyncHandler(async (req, res) => {
      const where = { id: req.params.id, storeId: req.store.id, revokedAt: null }
      const { count } = await prisma.mcpConnection.updateMany({ where, data: { scopes: parseScopes(req.body.scopes) } })
      if (!count) throw new AppError(404, 'Connection not found')
      res.json(serialize(await prisma.mcpConnection.findUniqueOrThrow({ where: { id: req.params.id } })))
    }),
  )

  router.delete(
    '/mcp/connections/:id',
    ownerOnly,
    asyncHandler(async (req, res) => {
      await disconnect(req.store.id, req.params.id)
      res.json({ ok: true })
    }),
  )

  // An app that waits for the owner's choice on /connect-ai.
  router.get(
    '/mcp/requests/:id',
    ownerOnly,
    asyncHandler(async (req, res) => {
      const request = await openRequest(req.params.id)
      const [limits, connections] = await Promise.all([access(req.store.id), activeConnections(req.store.id)])
      const known = connections.find(({ clientId }) => clientId === request.clientId)
      res.json({
        ...limits,
        app: { name: request.clientName, site: clientSite(request.clientId, request.redirectUri), onThisComputer: isLoopback(request.redirectUri) },
        store: { name: req.store.name, username: req.store.username, logo: req.store.logo },
        // What was chosen for this app before.
        chosen: known?.scopes ?? null,
        full: !known && connections.length >= limits.connections,
      })
    }),
  )

  // { allow: true, scopes } or { allow: false }. Answers with where the browser goes next.
  router.post(
    '/mcp/requests/:id',
    ownerOnly,
    asyncHandler(async (req, res) => {
      const request = await openRequest(req.params.id)
      const allow = req.body.allow === true
      const scopes = allow ? parseScopes(req.body.scopes) : null
      if (allow && !(await mcpLimits(req.store.id)).allowed) throw new AppError(403, 'AI assistants are not included in your plan')
      // Only one answer counts.
      const answered = async () => {
        const { count } = await prisma.mcpAuthRequest.deleteMany({ where: { id: request.id } })
        if (!count) throw new AppError(409, 'This request was already answered')
      }
      const { state, redirectUri, clientId, clientName: name, challenge } = request
      if (!allow) {
        await answered()
        return res.json({ redirectTo: redirectWith(redirectUri, { error: 'access_denied', state }) })
      }
      const code = await createCode(req.store, { name, clientId, scopes, challenge, redirectUri })
      await answered()
      res.json({ redirectTo: redirectWith(redirectUri, { code, state }) })
    }),
  )
}
