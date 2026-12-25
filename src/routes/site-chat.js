import { Router } from 'express'
import { asyncHandler } from '../lib/http.js'
import { publicSiteChat } from '../lib/site-chat.js'

const router = Router()

// { tawk: { propertyId, widgetId } }, or { tawk: null } while the chat of the landing page is off.
router.get('/', asyncHandler(async (_req, res) => res.json({ tawk: await publicSiteChat() })))

export default router
