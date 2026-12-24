// Downloads the current list of disposable email domains: npm run emails:update
// The API notices the new file within an hour. Run it once a month, for example with a cron job.
// The list is public domain (CC0): github.com/disposable-email-domains/disposable-email-domains
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { ALWAYS_FINE, listFile } from '../src/lib/emails.js'

const SOURCE = 'https://raw.githubusercontent.com/disposable-email-domains/disposable-email-domains/main/disposable_email_blocklist.conf'

const answer = await fetch(SOURCE, { signal: AbortSignal.timeout(30_000) })
if (!answer.ok) throw new Error(`The list could not be downloaded: ${answer.status}`)
const lines = (await answer.text()).split('\n').map((line) => line.trim().toLowerCase())
const found = [...new Set(lines.filter((line) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(line) && !ALWAYS_FINE.has(line)))].sort()

const before = readFileSync(listFile, { encoding: 'utf8', flag: 'a+' }).split('\n').filter((line) => line && !line.startsWith('#')).length
// Half a file, or an error page, must not open the door.
if (found.length < Math.max(5000, before * 0.7)) throw new Error(`The new list has only ${found.length} domains, so the old one stays (${before})`)

writeFileSync(`${listFile}.new`, `# Disposable email domains, public domain (CC0). Written by scripts/update-disposable-domains.js\n# ${SOURCE}\n${found.join('\n')}\n`)
renameSync(`${listFile}.new`, listFile)
console.log(`${found.length} domains (before: ${before})`)
