import 'dotenv/config'
import { prisma } from '../src/lib/prisma.js'

try {
  await prisma.$queryRaw`SELECT 1`
  console.log('Database connection: OK')
  process.exit(0)
} catch (err) {
  console.error('Database connection: FAILED')
  console.error(err.message)
  process.exit(1)
}