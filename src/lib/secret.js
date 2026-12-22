import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'crypto'

function getKey() {
  const secret = process.env.SMTP_ENCRYPTION_KEY || process.env.JWT_SECRET
  if (!secret) throw new Error('JWT_SECRET is required to store SMTP credentials')
  return scryptSync(secret, 'gocart-smtp', 32)
}

export function encryptSecret(plain) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', getKey(), iv)
  const encrypted = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`
}

export function decryptSecret(payload) {
  if (!payload) return ''
  const [ivHex, tagHex, dataHex] = String(payload).split(':')
  if (!ivHex || !tagHex || !dataHex) return ''
  const decipher = createDecipheriv('aes-256-gcm', getKey(), Buffer.from(ivHex, 'hex'))
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'))
  return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8')
}
