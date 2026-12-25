import { Router } from 'express'
import { logAdmin } from '../lib/admin-log.js'
import { asyncHandler } from '../lib/http.js'
import { sendList } from '../lib/lists.js'
import { adminTickets, changeTicket, readTicket, replyAsSupport, unreadForAdmin } from '../lib/support.js'

// The questions of all stores. Mounted by admin.js, which checks the admin role.
const router = Router()

router.get('/', asyncHandler((req, res) => sendList(req, res, adminTickets(req.user.id))))
router.get('/unread', asyncHandler(async (_req, res) => res.json({ unread: await unreadForAdmin() })))
router.get('/:id', asyncHandler(async (req, res) => res.json(await readTicket({ id: req.params.id }, 'admin'))))

// { message, images?, status? }
router.post('/:id/messages', asyncHandler(async (req, res) => {
  res.status(201).json(await replyAsSupport(req.user, req.params.id, req.body))
}))

// { status?, assignedToId? }
router.patch('/:id', asyncHandler(async (req, res) => {
  const { number, changed, ticket } = await changeTicket(req.user, req.params.id, req.body)
  if (changed.length) await logAdmin(req, 'ticket.changed', `#${number} ${ticket.subject}`, changed.join(', '))
  res.json(ticket)
}))

export default router
