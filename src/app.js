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
import storesRouter from './routes/stores.js'
import cartRouter from './routes/cart.js'
import addressesRouter from './routes/addresses.js'
import ordersRouter from './routes/orders.js'
import ratingsRouter from './routes/ratings.js'
import couponsRouter from './routes/coupons.js'
import vendorRouter from './routes/vendor.js'
import adminRouter from './routes/admin.js'
import plansRouter from './routes/plans.js'
import staffInvitesRouter from './routes/staff-invites.js'
import uploadsRouter, { uploadDir } from './routes/uploads.js'
import { errorHandler, notFound } from './middleware/error.js'

if (!process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET is required')
}

const app = express()

app.use(
  cors({
    origin: corsOriginOption(),
    credentials: true,
  }),
)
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
      stores: '/api/stores',
      cart: '/api/cart',
      addresses: '/api/addresses',
      orders: '/api/orders',
      ratings: '/api/ratings',
      coupons: '/api/coupons',
      plans: '/api/plans',
      staffInvites: '/api/staff-invites',
      uploads: '/api/uploads',
      vendor: '/api/vendor',
      admin: '/api/admin',
      smtp: '/api/admin/smtp',
    },
  })
})

app.use('/health', healthRouter)
app.use('/api/health', healthRouter)
app.use('/version', versionRouter)
app.use('/api/version', versionRouter)
app.use('/api/auth', authRouter)
app.use('/api/products', productsRouter)
app.use('/api/categories', categoriesRouter)
app.use('/api/currencies', currenciesRouter)
app.use('/api/banner', bannerRouter)
app.use('/api/stores', storesRouter)
app.use('/api/cart', cartRouter)
app.use('/api/addresses', addressesRouter)
app.use('/api/orders', ordersRouter)
app.use('/api/ratings', ratingsRouter)
app.use('/api/coupons', couponsRouter)
app.use('/api/plans', plansRouter)
app.use('/api/staff-invites', staffInvitesRouter)
app.use('/api/uploads', uploadsRouter)
app.use('/api/vendor', vendorRouter)
app.use('/api/admin', adminRouter)

app.use(
  '/uploads',
  express.static(uploadDir, {
    index: false,
    maxAge: '30d',
    setHeaders: (res) => res.setHeader('X-Content-Type-Options', 'nosniff'),
  }),
)

app.use(notFound)
app.use(errorHandler)

export default app