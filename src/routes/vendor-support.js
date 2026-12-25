import { asyncHandler } from '../lib/http.js'
import { sendList } from '../lib/lists.js'
import { ownerOnly } from '../lib/staff.js'
import { openTicket, readTicket, replyAsStore, storeTickets, unreadForStore } from '../lib/support.js'

// The store's own tickets. The owner writes to support, not the staff.
export function addSupportRoutes(router) {
  const own = (req) => ({ id: req.params.id, storeId: req.store.id })

  router.get('/support', ownerOnly, asyncHandler((req, res) => sendList(req, res, storeTickets(req.store.id))))
  router.get('/support/unread', ownerOnly, asyncHandler(async (req, res) => res.json({ unread: await unreadForStore(req.store.id) })))
  // An admin who looks at it as the vendor does not mark it as read for them.
  router.get('/support/:id', ownerOnly, asyncHandler(async (req, res) => res.json(await readTicket(own(req), 'store', { markRead: !req.impersonation }))))

  // { subject, category, message, images? }
  router.post('/support', ownerOnly, asyncHandler(async (req, res) => {
    res.status(201).json(await openTicket(req, req.body))
  }))

  // { message, images? }
  router.post('/support/:id/messages', ownerOnly, asyncHandler(async (req, res) => {
    res.status(201).json(await replyAsStore(req, req.params.id, req.body))
  }))
}
