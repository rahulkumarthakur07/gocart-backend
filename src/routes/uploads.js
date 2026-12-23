import express, { Router } from 'express'
import { AppError, asyncHandler } from '../lib/http.js'
import { storeImage } from '../lib/images.js'
import { requireAuth } from '../middleware/auth.js'

const router = Router()

// The file's own signature decides its type, not the name or header the client sent.
function isImage(buffer) {
  return (
    buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ||
    buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ||
    (buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP')
  )
}

// Answers with the large image as `url` and the small one as `thumbUrl`. Records keep `url`.
router.post(
  '/',
  requireAuth,
  express.raw({ type: ['image/*', 'application/octet-stream'], limit: '4mb' }),
  asyncHandler(async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !isImage(req.body)) throw new AppError(400, 'Upload a PNG, JPEG or WebP image')
    res.status(201).json(await storeImage(req.body))
  }),
)

export default router
