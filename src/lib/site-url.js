// The address of a storefront page, for emails. CORS_ORIGIN already names the storefront.
export function siteUrl(path = '') {
  const site = process.env.FRONTEND_URL || String(process.env.CORS_ORIGIN || '').split(',')[0].trim()
  return `${(/^https?:/.test(site) ? site : 'http://localhost:3000').replace(/\/$/, '')}${path}`
}

// The address of this API, as AI apps reach it. They compare it letter by letter.
export function apiUrl(path = '') {
  const fallback = process.env.NODE_ENV === 'production' ? 'https://api.yetiwize.com' : `http://localhost:${Number(process.env.PORT) || 4000}`
  return `${(process.env.PUBLIC_API_URL || fallback).trim().replace(/\/$/, '')}${path}`
}
