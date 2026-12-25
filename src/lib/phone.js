import { AppError } from './http.js'

// A Nepali mobile number as its ten digits, or null. Written with or without +977, and with
// spaces, dashes or brackets in it.
export function nepaliMobile(value) {
  const digits = typeof value === 'string' && /^\+?[\d\s().-]+$/.test(value.trim()) ? value.replace(/\D/g, '') : ''
  return digits.match(/^(?:(?:00)?977)?0?(9[678]\d{8})$/)?.[1] ?? null
}

export function requireNepaliMobile(value) {
  const phone = nepaliMobile(value)
  if (!phone) throw new AppError(400, 'Enter a Nepali mobile number with 10 digits, such as 98XXXXXXXX', 'invalid_phone')
  return phone
}

// The way orders and addresses have it.
export const writtenPhone = (phone) => `+977 ${phone}`

// A number of any country with its code, as "+91 9800000000". One of Nepal has to be a mobile.
export function requirePhone(value) {
  const [, code, rest = ''] = (typeof value === 'string' && value.trim().match(/^\+(\d{1,4})[\s-]*([\d\s().-]*)$/)) || []
  const number = rest.replace(/\D/g, '')
  if (code?.startsWith('977')) return writtenPhone(requireNepaliMobile(value))
  if (!code || /^0/.test(code) || number.length < 4 || code.length + number.length < 8 || code.length + number.length > 15) {
    throw new AppError(400, 'Enter a valid mobile number with its country code', 'invalid_phone')
  }
  return `+${code} ${number}`
}
