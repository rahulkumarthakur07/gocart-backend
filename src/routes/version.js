import { Router } from 'express'
import { getVersion } from '../lib/version.js'

const router = Router()

router.get('/', (_req, res) => {
  res.json(getVersion())
})

export default router
