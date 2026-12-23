import { prisma } from './prisma.js'
import { AppError } from './http.js'
import { bool, text } from './validate.js'

export const BANNER_ID = 'default'

export const DEFAULT_BANNER = {
  enabled: true,
  text: 'Get 20% OFF on Your First Order!',
  href: '/shop',
}

export function publicBanner(record) {
  return {
    enabled: record?.enabled ?? DEFAULT_BANNER.enabled,
    text: record?.text || DEFAULT_BANNER.text,
    href: record?.href || DEFAULT_BANNER.href,
  }
}

export async function getBannerRecord() {
  return (
    (await prisma.siteBanner.findUnique({ where: { id: BANNER_ID } })) ||
    prisma.siteBanner.create({ data: { id: BANNER_ID, ...DEFAULT_BANNER } })
  )
}

function sitePath(value) {
  const href = text(value, 'Page', 200)
  if (!href.startsWith('/') || href.startsWith('//') || href.includes('\\') || href.includes('://')) {
    throw new AppError(400, 'Page must be a site path such as /shop')
  }
  return href
}

export function parseBannerBody(body) {
  return {
    enabled: body.enabled === undefined ? true : bool(body.enabled, 'Show banner'),
    text: text(body.text, 'Offer text', 120),
    href: sitePath(body.href),
  }
}
