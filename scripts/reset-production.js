import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

if (process.env.CONFIRM_PRODUCTION_RESET !== 'yes') {
  console.error('Set CONFIRM_PRODUCTION_RESET=yes to wipe and reseed the database.')
  process.exit(1)
}

for (const name of ['BOOTSTRAP_ADMIN_PASSWORD', 'BOOTSTRAP_VENDOR_PASSWORD']) {
  if (!process.env[name] || process.env[name].length < 10) {
    console.error(`Set ${name} (at least 10 characters).`)
    process.exit(1)
  }
}

const prismaCli = path.join(root, 'node_modules/prisma/build/index.js')

execFileSync(process.execPath, [prismaCli, 'migrate', 'reset', '--force', '--skip-seed'], {
  cwd: root,
  stdio: 'inherit',
  env: process.env,
})

execFileSync(process.execPath, [path.join(root, 'prisma/seed-minimal.js')], {
  cwd: root,
  stdio: 'inherit',
  env: process.env,
})