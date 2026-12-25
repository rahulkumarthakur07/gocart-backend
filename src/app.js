import 'dotenv/config'
import cors from 'cors'
import express from 'express'
import { corsOriginOption } from './lib/cors.js'
import healthRouter from './routes/health.js'
import versionRouter from './routes/version.js'
import { getVersion } from './lib/version.js'
import authRouter from './routes/auth.js'
import productsRouter from './routes/products.js'
import categoriesRouter from './routes/categories.js'
import currenciesRouter from './routes/currencies.js'
import bannerRouter from './routes/banner.js'
import contactRouter from './routes/contact.js'
import paymentsRouter from './routes/payments.js'
import siteChatRouter from './routes/site-chat.js'
import newsletterRouter from './routes/newsletter.js'
import sitemapRouter from './routes/sitemap.js'
import storesRouter from './routes/stores.js'
import cartRouter from './routes/cart.js'
import accountRouter from './routes/account.js'
import addressesRouter from './routes/addresses.js'
import checkoutRouter from './routes/checkout.js'
import ordersRouter from './routes/orders.js'
import trackRouter from './routes/track.js'
import ratingsRouter from './routes/ratings.js'
import couponsRouter from './routes/coupons.js'
import vendorRouter from './routes/vendor.js'
import adminRouter from './routes/admin.js'
import mcpRouter from './routes/mcp.js'
import plansRouter from './routes/plans.js'
import staffInvitesRouter from './routes/staff-invites.js'
import visitsRouter from './routes/visits.js'
import shareLinksRouter from './routes/share-links.js'
import uploadsRouter from './routes/uploads.js'
import { uploadDir } from './lib/images.js'
import { errorHandler, notFound } from './middleware/error.js'

if (!process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET is required')
}

const app = express()

// Reads the visitor's address from X-Forwarded-For when a proxy on this machine sends it.
// TRUST_PROXY is the number of proxies in front of the API, if there are more.
app.set('trust proxy', Number(process.env.TRUST_PROXY) || 'loopback')
app.disable('x-powered-by')
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'no-referrer')
  next()
})

app.use(
  cors({
    origin: corsOriginOption(),
    credentials: true,
  }),
)
// A spreadsheet is larger than anything else that is sent as JSON.
app.use('/api/vendor/import', express.json({ limit: '3mb' }))
app.use(express.json())

app.get('/', (_req, res) => {
  const { version } = getVersion()
  res.json({
    name: 'Yetiwize API',
    version,
    endpoints: {
      health: '/health',
      healthLegacy: '/api/health',
      version: '/version',
      versionLegacy: '/api/version',
      auth: '/api/auth',
      products: '/api/products',
      categories: '/api/categories',
      currencies: '/api/currencies',
      banner: '/api/banner',
      contact: '/api/contact',
      siteChat: '/api/site-chat',
      newsletter: '/api/newsletter',
      sitemap: '/api/sitemap',
      stores: '/api/stores',
      cart: '/api/cart',
      addresses: '/api/addresses',
      checkout: '/api/checkout',
      orders: '/api/orders',
      track: '/api/track',
      payments: '/api/payments',
      ratings: '/api/ratings',
      coupons: '/api/coupons',
      plans: '/api/plans',
      staffInvites: '/api/staff-invites',
      uploads: '/api/uploads',
      visits: '/api/visits',
      shareLinks: '/api/share-links',
      vendor: '/api/vendor',
      admin: '/api/admin',
      smtp: '/api/admin/smtp',
      mcp: '/mcp',
    },
  })
})

app.use('/health', healthRouter)
app.use('/api/health', healthRouter)
app.use('/version', versionRouter)
app.use('/api/version', versionRouter)
app.use('/api/auth', authRouter)
app.use('/api/account', accountRouter)
app.use('/api/products', productsRouter)
app.use('/api/categories', categoriesRouter)
app.use('/api/currencies', currenciesRouter)
app.use('/api/banner', bannerRouter)
app.use('/api/contact', contactRouter)
app.use('/api/site-chat', siteChatRouter)
app.use('/api/newsletter', newsletterRouter)
app.use('/api/sitemap', sitemapRouter)
app.use('/api/stores', storesRouter)
app.use('/api/cart', cartRouter)
app.use('/api/addresses', addressesRouter)
app.use('/api/checkout', checkoutRouter)
app.use('/api/orders', ordersRouter)
app.use('/api/track', trackRouter)
app.use('/api/payments', paymentsRouter)
app.use('/api/ratings', ratingsRouter)
app.use('/api/coupons', couponsRouter)
app.use('/api/plans', plansRouter)
app.use('/api/staff-invites', staffInvitesRouter)
app.use('/api/uploads', uploadsRouter)
app.use('/api/visits', visitsRouter)
app.use('/api/share-links', shareLinksRouter)
app.use('/api/vendor', vendorRouter)
app.use('/api/admin', adminRouter)
// /mcp, /oauth and /.well-known, for AI apps.
app.use(mcpRouter)

app.use(
  '/uploads',
  express.static(uploadDir, {
    index: false,
    maxAge: '30d',
    setHeaders: (res) => {
      res.setHeader('X-Content-Type-Options', 'nosniff')
      // Only pictures are ever stored. If a file were something else, it could not run.
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
    },
  }),
)

app.use(notFound)
app.use(errorHandler)

export default app