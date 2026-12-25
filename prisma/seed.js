import 'dotenv/config'
import { PrismaClient } from '@prisma/client'
import bcrypt from 'bcryptjs'
import { cpSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PLANS } from '../src/lib/plan-catalog.js'
import { TEMPLATES } from '../src/lib/template-catalog.js'
import { ROLE_PERMISSIONS } from '../src/lib/staff.js'
import { seedYetiwiseVendor } from './seed-yetiwise-vendor.js'

const prisma = new PrismaClient()

const password = async (value) => bcrypt.hash(value, 10)

const DAY = 24 * 60 * 60 * 1000
const here = path.dirname(fileURLToPath(import.meta.url))

// This script deletes every row, so it only runs against a database on this machine.
// Production uses localhost too, so NODE_ENV=production is refused as well.
function assertLocalDatabase() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to seed: this script does not run in production')
  }
  let host = ''
  try {
    host = new URL(process.env.DATABASE_URL).hostname
  } catch {
    // Handled below: an unreadable URL is not a local one.
  }
  if (!['localhost', '127.0.0.1', '[::1]'].includes(host)) {
    throw new Error('Refusing to seed: DATABASE_URL does not point at a local database')
  }
}

function copyDemoImages() {
  const target = process.env.UPLOAD_DIR || path.join(here, '..', 'uploads')
  mkdirSync(path.join(target, 'demo'), { recursive: true })
  cpSync(path.join(here, 'demo-images'), path.join(target, 'demo'), { recursive: true })
}

async function main() {
  assertLocalDatabase()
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
  await prisma.siteBanner.create({
    data: { id: 'default', enabled: true, text: 'Get 20% OFF on Your First Order!', href: '/shop' },
  })
  await prisma.user.deleteMany()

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
        // They are listed by age.
        createdAt: new Date(Date.now() + index),
        plans: { create: plans.map((planId) => ({ planId })) },
      },
    })
  }

  const usd = await prisma.currency.create({
    data: { code: 'USD', name: 'US Dollar', symbol: '$', isDefault: true },
  })
  await prisma.currency.createMany({
    data: [
      { code: 'NPR', name: 'Nepalese Rupee', symbol: 'Rs', locale: 'en-IN' },
      { code: 'INR', name: 'Indian Rupee', symbol: '₹', locale: 'en-IN' },
      { code: 'EUR', name: 'Euro', symbol: '€', locale: 'en-IE' },
    ],
  })

  const admin = await prisma.user.create({
    data: {
      name: 'Yetiwize Admin',
      email: 'admin@gocart.local',
      password: await password('Admin123!'),
      role: 'ADMIN',
      emailVerified: true,
      image: '',
    },
  })

  const happyOwner = await prisma.user.create({
    data: {
      name: 'Happy Shop Owner',
      email: 'happyshop@gocart.local',
      password: await password('Vendor123!'),
      role: 'VENDOR',
      emailVerified: true,
      image: '',
    },
  })

  const techOwner = await prisma.user.create({
    data: {
      name: 'Tech Bazaar Owner',
      email: 'techbazaar@gocart.local',
      password: await password('Vendor123!'),
      role: 'VENDOR',
      emailVerified: true,
      image: '',
    },
  })

  const customer = await prisma.user.create({
    data: {
      name: 'Yetiwize Customer',
      email: 'customer@gocart.local',
      password: await password('Customer123!'),
      role: 'CUSTOMER',
      emailVerified: true,
      image: '',
    },
  })

  const pendingOwner = await prisma.user.create({
    data: {
      name: 'Pending Vendor',
      email: 'pending@gocart.local',
      password: await password('Vendor123!'),
      role: 'VENDOR',
      emailVerified: true,
      image: '',
    },
  })

  const happyShop = await prisma.store.create({
    data: {
      userId: happyOwner.id,
      currencyId: usd.id,
      name: 'Happy Shop',
      username: 'happyshop',
      description:
        'At Happy Shop, we believe shopping should be simple, smart, and satisfying.',
      address: '3rd Floor, Happy Shop, New Building, 123 street, NY, US',
      status: 'approved',
      isActive: true,
      logo: '/uploads/demo/happyshop.webp',
      subscription: {
        create: { planId: 'growth', status: 'active', currentPeriodEnd: new Date(Date.now() + 30 * DAY) },
      },
      email: 'happyshop@example.com',
      contact: '+0 123456789',
    },
  })

  const techBazaar = await prisma.store.create({
    data: {
      userId: techOwner.id,
      currencyId: usd.id,
      name: 'Tech Bazaar',
      username: 'techbazaar',
      description: 'Tech Bazaar — gadgets, accessories, and everyday electronics.',
      address: '123 Maplewood Drive Springfield, IL 62704 USA',
      status: 'approved',
      isActive: true,
      logo: '/uploads/demo/techbazaar.webp',
      subscription: {
        create: { planId: 'starter', status: 'active', currentPeriodEnd: null },
      },
      email: 'techbazaar@example.com',
      contact: '+0 1234567890',
    },
  })

  await prisma.store.create({
    data: {
      userId: pendingOwner.id,
      currencyId: usd.id,
      name: 'Pending Gadgets',
      username: 'pending-gadgets',
      description: 'Waiting for admin approval.',
      address: '12 Market Street, NY, US',
      status: 'pending',
      isActive: false,
      logo: '',
      subscription: { create: { planId: 'starter', status: 'active' } },
      email: 'pending@example.com',
      contact: '+0 1111111111',
    },
  })

  const staff = await prisma.user.create({
    data: {
      name: 'Happy Shop Staff',
      email: 'staff@gocart.local',
      password: await password('Staff123!'),
      role: 'CUSTOMER',
      emailVerified: true,
      image: '',
    },
  })
  await prisma.staffMember.create({
    data: {
      storeId: happyShop.id,
      userId: staff.id,
      email: staff.email,
      role: 'ORDERS',
      permissions: ROLE_PERMISSIONS.ORDERS,
      joinedAt: new Date(),
    },
  })

  const products = [
    {
      name: 'Modern table lamp',
      description: 'Modern table lamp with a sleek design.',
      mrp: 40,
      price: 29,
      category: 'Decoration',
      storeId: happyShop.id,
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
      storeId: happyShop.id,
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
      storeId: happyShop.id,
      quantity: 12,
      sku: 'HS-003',
      images: ['/uploads/demo/product-6.webp'],
    },
    {
      name: 'Home theater',
      description: 'Home theater speaker set for movie nights.',
      mrp: 99,
      price: 79,
      category: 'Speakers',
      storeId: happyShop.id,
      quantity: 15,
      sku: 'HS-004',
      images: ['/uploads/demo/product-8.webp'],
    },
    {
      name: 'Smart home cleaner',
      description: 'Robot cleaner that maps every room.',
      mrp: 199,
      price: 149,
      category: 'Decoration',
      storeId: happyShop.id,
      quantity: 14,
      sku: 'HS-005',
      images: ['/uploads/demo/product-12.webp'],
    },
    {
      name: 'Wireless headphones',
      description: 'Comfortable wireless headphones for daily use.',
      mrp: 50,
      price: 29,
      category: 'Headphones',
      storeId: techBazaar.id,
      quantity: 40,
      sku: 'TB-006',
      images: ['/uploads/demo/product-4.webp'],
    },
    {
      name: 'Apple Smart Watch',
      description: 'Smart watch with fitness tracking.',
      mrp: 60,
      price: 29,
      category: 'Watch',
      storeId: techBazaar.id,
      quantity: 32,
      sku: 'TB-007',
      images: ['/uploads/demo/product-10.webp'],
    },
    {
      name: 'Apple Wireless Earbuds',
      description: 'Wireless earbuds with a pocket charging case.',
      mrp: 89,
      price: 69,
      category: 'Earbuds',
      storeId: techBazaar.id,
      quantity: 36,
      sku: 'TB-008',
      images: ['/uploads/demo/product-9.webp'],
    },
    {
      name: 'RGB Gaming Mouse',
      description: 'Gaming mouse with adjustable lighting.',
      mrp: 39,
      price: 25,
      category: 'Mouse',
      storeId: techBazaar.id,
      quantity: 28,
      sku: 'TB-009',
      images: ['/uploads/demo/product-11.webp'],
    },
  ]

  // The first ten are the ones the categories migration adds, Shoes and the sizes come from
  // the product_options migration.
  const SIZES = {
    Clothing: ['XS', 'S', 'M', 'L', 'XL', 'XXL'],
    Shoes: ['36', '37', '38', '39', '40', '41', '42', '43', '44', '45', '46'],
  }
  const categories = [
    'Electronics', 'Clothing', 'Home & Kitchen', 'Beauty & Health', 'Toys & Games',
    'Sports & Outdoors', 'Books & Media', 'Food & Drink', 'Hobbies & Crafts', 'Others', 'Shoes',
    ...products.map((product) => product.category),
  ]
  await prisma.category.createMany({ data: [...new Set(categories)].map((name) => ({ name, sizes: SIZES[name] || [] })) })

  const created = []
  for (const product of products) {
    created.push(await prisma.product.create({ data: product }))
  }

  await prisma.offer.create({
    data: {
      storeId: happyShop.id,
      productId: created[0].id,
      name: 'Lamp week',
      type: 'PERCENT',
      value: 20,
      startsAt: new Date(Date.now() - DAY),
      endsAt: new Date(Date.now() + 60 * DAY),
    },
  })

  await prisma.coupon.createMany({
    data: [
      {
        code: 'NEW20',
        description: '20% Off for New Users',
        discount: 20,
        forNewUser: true,
        forMember: false,
        isPublic: true,
        expiresAt: new Date('2027-12-31'),
      },
      {
        code: 'OFF10',
        description: '10% Off for All Users',
        discount: 10,
        forNewUser: false,
        forMember: false,
        isPublic: true,
        expiresAt: new Date('2027-12-31'),
      },
    ],
  })

  await prisma.address.create({
    data: {
      userId: customer.id,
      name: 'Yetiwize Customer',
      email: customer.email,
      street: 'Baluwatar 4',
      city: 'Kathmandu',
      state: 'Bagmati',
      zip: '44600',
      country: 'Nepal',
      phone: '+977 9800000000',
    },
  })

  console.log('Seeded Yetiwize database')
  console.log('Admin    admin@gocart.local / Admin123!')
  console.log('Vendor   happyshop@gocart.local / Vendor123!')
  console.log('Vendor   techbazaar@gocart.local / Vendor123!')
  console.log('Pending  pending@gocart.local / Vendor123!')
  console.log('Customer customer@gocart.local / Customer123!')
  // The tests count on the stores above only.
  if (process.env.SEED_YETIWISE !== 'false') {
    const yetiwise = await seedYetiwiseVendor()
    console.log('Vendor   yetiwise@gmail.com / 1234567890')
    console.log(`Yetiwise store /b/${yetiwise.store}: ${yetiwise.products} products, ${yetiwise.orders} orders`)
  }
  console.log(`Admin id: ${admin.id}`)
}

main()
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
