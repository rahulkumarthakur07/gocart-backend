import express, { Router } from 'express'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AppError, asyncHandler } from '../lib/http.js'
import { requireAuth } from '../middleware/auth.js'

export const uploadDir =
  process.env.UPLOAD_DIR ||
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'uploads')

const router = Router()

// The file's own signature decides its type, not the name or header the client sent.
function imageExtension(buffer) {
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png'
  if (buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'jpg'
  if (buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP') return 'webp'
  return null
}

router.post(
  '/',
  requireAuth,
  express.raw({ type: ['image/*', 'application/octet-stream'], limit: '4mb' }),
  asyncHandler(async (req, res) => {
    const extension = Buffer.isBuffer(req.body) ? imageExtension(req.body) : null
    if (!extension) throw new AppError(400, 'Upload a PNG, JPEG or WebP image')

    const name = `${randomUUID()}.${extension}`
    await mkdir(uploadDir, { recursive: true })
    await writeFile(path.join(uploadDir, name), req.body)
    res.status(201).json({ url: `/uploads/${name}` })
  }),
)

export default router
