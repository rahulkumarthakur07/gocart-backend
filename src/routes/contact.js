import { Router } from 'express'
import { getContact } from '../lib/contact.js'
import { asyncHandler } from '../lib/http.js'

const router = Router()

router.get('/', asyncHandler(async (_req, res) => res.json(await getContact())))

export default router
