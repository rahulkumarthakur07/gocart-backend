// Email addresses of shoppers: written one way, and not from a throwaway inbox.
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { domainToASCII, fileURLToPath } from 'node:url'
import { AppError } from './http.js'
import { text } from './validate.js'

// One domain per line. scripts/update-disposable-domains.js downloads the current list.
export const listFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'disposable-domains.txt')
const CHECK_EVERY = 60 * 60 * 1000

// Never blocked, whatever a list says: large providers, and relays that forward to a real inbox.
export const ALWAYS_FINE = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com', 'ymail.com', 'aol.com',
  'icloud.com', 'me.com', 'mac.com', 'proton.me', 'protonmail.com', 'pm.me', 'zoho.com', 'zohomail.com', 'gmx.com', 'gmx.net', 'gmx.de', 'web.de',
  'mail.com', 'yandex.com', 'yandex.ru', 'mail.ru', 'fastmail.com', 'tutanota.com', 'tuta.com', 'hey.com', 'qq.com', '163.com', '126.com',
  'rediffmail.com', 'naver.com', 'privaterelay.appleid.com', 'mozmail.com', 'duck.com', 'wlink.com.np', 'ntc.net.np', 'yetiwize.com',
])

let domains = new Set()
let readAt = 0
let changedAt = 0

// Read again when the file was replaced, so an update needs no restart.
function blocked() {
  if (Date.now() - readAt < CHECK_EVERY) return domains
  readAt = Date.now()
  try {
    const { mtimeMs } = statSync(listFile)
    if (mtimeMs !== changedAt) {
      const next = new Set(readFileSync(listFile, 'utf8').split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#')))
      if (next.size) domains = next
      changedAt = mtimeMs
    }
  } catch (error) {
    // Orders go on with the list from before, and the code still proves the address.
    console.error('The list of disposable email domains could not be read:', error.message)
  }
  return domains
}

// Lower case, without spaces, and the domain the way DNS writes it. The part after a + stays: it
// is part of the address.
export function normalizeEmail(value) {
  const written = text(value, 'Email', 254).normalize('NFKC')
  const at = written.lastIndexOf('@')
  const name = written.slice(0, at).toLowerCase()
  const domain = domainToASCII(written.slice(at + 1).replace(/\.$/, '')).toLowerCase()
  const label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
  if (at < 1 || name.length > 64 || !/^[^\s@"(),:;<>[\\\]]+$/.test(name) || /^\.|\.\.|\.$/.test(name) || !new RegExp(`^(?:${label}\\.)+(?!\\d+$)${label}$`).test(domain)) {
    throw new AppError(400, 'Enter a valid email address, such as name@example.com', 'invalid_email')
  }
  return `${name}@${domain}`
}

// Also finds inboxes on a subdomain of a listed domain.
export function isDisposable(email) {
  const parts = email.slice(email.lastIndexOf('@') + 1).split('.')
  const names = parts.map((_, index) => parts.slice(index).join('.')).slice(0, -1)
  const list = blocked()
  for (const name of names) {
    if (ALWAYS_FINE.has(name)) return false
    if (list.has(name)) return true
  }
  return false
}

export function realEmail(value) {
  const email = normalizeEmail(value)
  if (isDisposable(email)) {
    throw new AppError(400, 'Temporary email addresses cannot be used to order. Enter one you can still open later, so we can send you news about your order.', 'disposable_email')
  }
  return email
}
