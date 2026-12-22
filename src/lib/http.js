export class AppError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next)
  }
}

export function requireFields(body, fields) {
  const missing = fields.filter((field) => {
    const value = body?.[field]
    return value == null || value === ''
  })
  if (missing.length) {
    throw new AppError(400, `Required: ${missing.join(', ')}`)
  }
}
