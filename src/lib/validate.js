import { AppError } from './http.js'

export function text(value, label, max = 200) {
  const result = typeof value === 'string' ? value.trim() : ''
  if (!result) throw new AppError(400, `${label} is required`)
  if (result.length > max) throw new AppError(400, `${label} must be ${max} characters or fewer`)
  return result
}

export function email(value, label = 'Email') {
  const result = text(value, label)
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result)) throw new AppError(400, `${label} is invalid`)
  return result
}

function toNumber(value) {
  return value === '' || value === null || typeof value === 'boolean' ? NaN : Number(value)
}

export function money(value, label) {
  const amount = toNumber(value)
  if (!Number.isFinite(amount) || amount < 0.01 || amount > 10_000_000) {
    throw new AppError(400, `${label} must be more than 0`)
  }
  return Math.round(amount * 100) / 100
}

export function integer(value, label, { min = 0, max = 1_000_000 } = {}) {
  const amount = toNumber(value)
  if (!Number.isInteger(amount) || amount < min || amount > max) {
    throw new AppError(400, `${label} must be a whole number between ${min} and ${max}`)
  }
  return amount
}

export function date(value, label) {
  const result = new Date(value)
  if (!value || Number.isNaN(result.getTime())) throw new AppError(400, `${label} is not a valid date`)
  return result
}

export function bool(value, label) {
  if (typeof value !== 'boolean') throw new AppError(400, `${label} must be true or false`)
  return value
}

// An image is a file from POST /api/uploads or an http(s) link.
export function image(value, label = 'Image') {
  const result = String(value ?? '').trim()
  const isUpload = /^\/uploads\/[\w-]+(\/[\w-]+)?\.(png|jpg|webp)$/.test(result)
  if (!isUpload && !(result.length <= 2000 && /^https?:\/\/[^\s]+$/.test(result))) {
    throw new AppError(400, `${label} must be an uploaded image`)
  }
  return result
}
