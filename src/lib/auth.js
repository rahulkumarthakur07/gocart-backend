import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'

const SALT_ROUNDS = 10

export function hashPassword(password) {
  return bcrypt.hash(password, SALT_ROUNDS)
}

export function comparePassword(password, hash) {
  return bcrypt.compare(password, hash)
}

export function signToken(user) {
  return jwt.sign(
    { sub: user.id, role: user.role },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '7d' },
  )
}

// For an admin who works in the dashboard of a store: the seller's account, for as long as the
// record of it is open. See lib/impersonation.js.
export function signImpersonation(user, { id, expiresAt }) {
  return jwt.sign({ sub: user.id, role: user.role, imp: id, exp: Math.floor(expiresAt.getTime() / 1000) }, process.env.JWT_SECRET)
}

export function signResetToken(email) {
  return jwt.sign(
    { email, purpose: 'RESET_PASSWORD' },
    process.env.JWT_SECRET,
    { expiresIn: '15m' },
  )
}

export function verifyToken(token) {
  return jwt.verify(token, process.env.JWT_SECRET)
}

export function readBearerToken(req) {
  const header = req.headers.authorization || ''
  if (header.startsWith('Bearer ')) return header.slice(7)
  return null
}
