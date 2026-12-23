import { AppError } from '../lib/http.js'

export function notFound(_req, _res, next) {
  next(new AppError(404, 'Route not found'))
}

export function errorHandler(err, _req, res, _next) {
  if (err?.code === 'P2002') {
    return res.status(409).json({ error: 'A record with that unique value already exists' })
  }
  if (err?.code === 'P2025') {
    return res.status(404).json({ error: 'Record not found' })
  }

  const status = err.status || 500
  if (status >= 500) console.error(err)
  if (err.retryAfter) res.setHeader('Retry-After', String(err.retryAfter))
  res.status(status).json({
    error: status >= 500 ? 'Internal server error' : err.message,
  })
}
