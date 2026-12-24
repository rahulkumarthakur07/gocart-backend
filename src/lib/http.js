export class AppError extends Error {
  // `reason` is a word for the client, where it has to tell errors with the same status apart.
  constructor(status, message, reason) {
    super(message)
    this.status = status
    this.reason = reason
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
