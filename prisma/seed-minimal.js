import 'dotenv/config'
import { PrismaClient } from '@prisma/client'
import bcrypt from 'bcryptjs'
import { cpSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PLANS } from '../src/lib/plan-catalog.js'
import { TEMPLATES } from '../src/lib/template-catalog.js'

const prisma = new PrismaClient()

const password = async (value) => bcrypt.hash(value, 10)
const DAY = 24 * 60 * 60 * 1000
const here = path.dirname(fileURLToPath(import.meta.url))

function assertAllowed() {
  if (process.env.CONFIRM_PRODUCTION_RESET === 'yes') return
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing minimal seed: set CONFIRM_PRODUCTION_RESET=yes to wipe production')
  }
  let host = ''
  try {
    host = new URL(process.env.DATABASE_URL).hostname
  } catch {
  // unreadable URL blocks the run below
  }
  if (!['localhost', '127.0.0.1', '[::1]'].includes(host)) {
    throw new Error('Refusing minimal seed: set CONFIRM_PRODUCTION_RESET=yes for a remote database')
  }
}

function requireBootstrapSecret(name) {
  const value = process.env[name]
  if (!value || value.length < 10) {
    throw new Error(`Missing or weak ${name} (min 10 characters)`)
  }
  return value
}

function copyDemoImages() {
  const target = process.env.UPLOAD_DIR || path.join(here, '..', 'uploads')
  mkdirSync(path.join(target, 'demo'), { recursive: true })
  cpSync(path.join(here, 'demo-images'), path.join(target, 'demo'), { recursive: true })
}

async function main() {
  assertAllowed()
  const adminEmail = process.env.BOOTSTRAP_ADMIN_EMAIL || 'admin@yetiwize.com'
  const vendorEmail = process.env.BOOTSTRAP_VENDOR_EMAIL || 'happyshop@yetiwize.com'
  const adminPass = requireBootstrapSecret('BOOTSTRAP_ADMIN_PASSWORD')
  const vendorPass = requireBootstrapSecret('BOOTSTRAP_VENDOR_PASSWORD')

  copyDemoImages()

  await prisma.rating.deleteMany()
  await prisma.orderItem.deleteMany()
  await prisma.order.deleteMany()
  await prisma.purchase.deleteMany()
  await prisma.address.deleteMany()
  await prisma.offer.deleteMany()
  await prisma.subscription.deleteMany()
  await prisma.storeIntegration.deleteMany()
  await prisma.storeSmtp.deleteMany()
  await prisma.product.deleteMany()
  await prisma.category.deleteMany()
  await prisma.store.deleteMany()
  await prisma.template.deleteMany()
  await prisma.currency.deleteMany()
  await prisma.coupon.deleteMany()
  await prisma.otpCode.deleteMany()
  await prisma.smtpSettings.deleteMany()
  await prisma.siteBanner.deleteMany()
  await prisma.staffMember.deleteMany()
  await prisma.user.deleteMany()

  await prisma.siteBanner.create({
    data: { id: 'default', enabled: true, text: 'Get 20% OFF on Your First Order!', href: '/shop' },
  })

  await prisma.integrationSwitch.deleteMany()
  await prisma.plan.deleteMany({ where: { id: { notIn: PLANS.map((plan) => plan.id) } } })
  for (const { id, integrations, ...plan } of PLANS) {
    const data = { ...plan, isActive: true }
    const create = integrations.map((key) => ({ key }))
    await prisma.plan.upsert({
      where: { id },
      create: { id, ...data, integrations: { create } },
      update: { ...data, integrations: { deleteMany: {}, create } },
    })
  }

  for (const [index, { id, name, description, plans, page }] of TEMPLATES.entries()) {
    await prisma.template.create({
      data: {
        id, slug: id, name, description, draft: page, published: page, isPublished: true, publishedAt: new Date(),
        createdAt: new Date(Date.now() + index),
        plans: { create: plans.map((planId) => ({ planId })) },
      },
    })
  }

  const usd = await prisma.currency.create({
    data: { code: 'USD', name: 'US Dollar', symbol: '$', isDefault: true },
  })

  const admin = await prisma.user.create({
    data: {
      name: 'Yetiwize Admin',
      email: adminEmail,
      password: await password(adminPass),
      role: 'ADMIN',
      emailVerified: true,
      image: '',
    },
  })

  const vendorOwner = await prisma.user.create({
    data: {
      name: 'Happy Shop Owner',
      email: vendorEmail,
      password: await password(vendorPass),
      role: 'VENDOR',
      emailVerified: true,
      image: '',
    },
  })

  await prisma.store.create({
    data: {
      userId: vendorOwner.id,
      currencyId: usd.id,
      name: 'Happy Shop',
      username: 'happyshop',
      description: 'At Happy Shop, we believe shopping should be simple, smart, and satisfying.',
      address: '3rd Floor, Happy Shop, New Building, 123 street, NY, US',
      status: 'approved',
      isActive: true,
      logo: '/uploads/demo/happyshop.webp',
      subscription: {
        create: { planId: 'growth', status: 'active', currentPeriodEnd: new Date(Date.now() + 30 * DAY) },
      },
      email: vendorEmail,
      contact: '+0 123456789',
    },
  })

  const products = [
    {
      name: 'Modern table lamp',
      description: 'Modern table lamp with a sleek design.',
      mrp: 40,
      price: 29,
      category: 'Decoration',
      storeId: undefined,
      quantity: 24,
      sku: 'HS-001',
      images: ['/uploads/demo/product-1.webp'],
    },
    {
      name: 'Smart speaker gray',
      description: 'Compact smart speaker with rich sound.',
      mrp: 50,
      price: 29,
      category: 'Speakers',
      quantity: 18,
      sku: 'HS-002',
      images: ['/uploads/demo/product-2.webp'],
    },
    {
      name: 'Security camera',
      description: 'Indoor security camera with night vision.',
      mrp: 59,
      price: 45,
      category: 'Camera',
      quantity: 12,
      sku: 'HS-003',
      images: ['/uploads/demo/product-6.webp'],
    },
  ]

  const store = await prisma.store.findFirstOrThrow({ where: { username: 'happyshop' } })
  const categories = [
    'Electronics', 'Clothing', 'Home & Kitchen', 'Beauty & Health', 'Toys & Games',
    'Sports & Outdoors', 'Books & Media', 'Food & Drink', 'Hobbies & Crafts', 'Others',
    ...products.map((product) => product.category),
  ]
  await prisma.category.createMany({ data: [...new Set(categories)].map((name) => ({ name })) })

  for (const product of products) {
    await prisma.product.create({ data: { ...product, storeId: store.id } })
  }

  console.log('BOOTSTRAP_COMPLETE')
  console.log(`ADMIN_EMAIL=${adminEmail}`)
  console.log(`VENDOR_EMAIL=${vendorEmail}`)
  console.log(`ADMIN_ID=${admin.id}`)
}

main()
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })