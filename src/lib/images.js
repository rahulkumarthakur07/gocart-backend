// Every uploaded product image and logo is stored twice: <id>-full.webp for the large view
// and <id>-thumb.webp for lists. The name says that both exist; older uploads are one file
// under another name. frontend/lib/images.js follows the same rule.
import { randomUUID } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AppError } from './http.js'
import { prisma } from './prisma.js'

export const uploadDir =
  process.env.UPLOAD_DIR ||
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'uploads')

const FULL = { edge: 1600, quality: 85 }
const THUMB = { edge: 400, quality: 65 }
const MAX_PIXELS = 50_000_000

export const thumbOf = (url) => url.replace(/-full\.webp$/, '-thumb.webp')

// Loaded on first use, so a host that cannot run it loses uploads and not the whole API.
let loading
function loadSharp() {
  loading ??= import('sharp').then(({ default: sharp }) => {
    // Shared hosting: keep memory and threads low.
    sharp.cache(false)
    sharp.concurrency(1)
    return sharp
  })
  return loading.catch((error) => {
    console.error('sharp could not be loaded:', error.message)
    throw new AppError(503, 'Images cannot be uploaded right now')
  })
}

// Turns the picture the way its camera says, then drops the metadata, with any location in it.
async function resize(sharp, buffer, { edge, quality }) {
  return sharp(buffer, { limitInputPixels: MAX_PIXELS, failOn: 'error' })
    .rotate()
    .resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true })
    .webp({ quality })
    .toBuffer()
}

export async function storeImage(buffer) {
  const sharp = await loadSharp()
  let full, thumb
  try {
    full = await resize(sharp, buffer, FULL)
    thumb = await resize(sharp, buffer, THUMB)
  } catch {
    throw new AppError(400, 'This image is damaged or too large. Try another one.')
  }
  const url = `/uploads/${randomUUID()}-full.webp`
  const thumbUrl = thumbOf(url)
  await mkdir(uploadDir, { recursive: true })
  await writeFile(path.join(uploadDir, path.basename(thumbUrl)), thumb)
  await writeFile(path.join(uploadDir, path.basename(url)), full)
  return { url, thumbUrl }
}

async function isUsed(url) {
  const urls = [url, thumbOf(url)]
  const counts = await Promise.all([
    prisma.product.count({ where: { images: { hasSome: urls } } }),
    prisma.productColor.count({ where: { images: { hasSome: urls } } }),
    prisma.orderItem.count({ where: { image: { in: urls } } }),
    prisma.store.count({ where: { logo: { in: urls } } }),
    prisma.storeCategory.count({ where: { image: { in: urls } } }),
    prisma.user.count({ where: { image: { in: urls } } }),
    prisma.supportMessage.count({ where: { images: { hasSome: urls } } }),
  ])
  if (counts.some((count) => count > 0)) return true
  // Pages of templates and stores are JSON, with the path somewhere inside.
  const [{ used }] = await prisma.$queryRaw`
    SELECT EXISTS (SELECT 1 FROM "Template" WHERE "thumbnail" = ${url} OR strpos("draft"::text || COALESCE("published"::text, ''), ${url}) > 0)
        OR EXISTS (SELECT 1 FROM "StoreSiteDraft" WHERE strpos("page"::text || "content"::text, ${url}) > 0)
        OR EXISTS (SELECT 1 FROM "StoreSiteVersion" WHERE strpos("page"::text || "content"::text, ${url}) > 0) AS "used"`
  return used
}

// Deletes the files of images a record had `before` and no longer has, unless something else
// shows them. Call it after the change is saved. It never fails the request: a file left
// behind does no harm. Links and the seed's demo images are not touched.
export async function removeUnused(before, after = []) {
  for (const url of new Set(before)) {
    if (after.includes(url) || !/^\/uploads\/[0-9a-f-]{36}(-full)?\.(png|jpg|webp)$/.test(url)) continue
    try {
      if (await isUsed(url)) continue
      for (const name of new Set([url, thumbOf(url)])) {
        await rm(path.join(uploadDir, path.basename(name)), { force: true })
      }
      await prisma.upload.deleteMany({ where: { url } })
    } catch (error) {
      console.error('An unused image could not be deleted:', error.message)
    }
  }
}
