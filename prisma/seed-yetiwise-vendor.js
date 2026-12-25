import 'dotenv/config'
import { PrismaClient } from '@prisma/client'
import bcrypt from 'bcryptjs'
import { cpSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ROLE_PERMISSIONS } from '../src/lib/staff.js'

const prisma = new PrismaClient()
const DAY = 24 * 60 * 60 * 1000
const here = path.dirname(fileURLToPath(import.meta.url))
const VENDOR_EMAIL = 'yetiwise@gmail.com'
const VENDOR_PASSWORD = '1234567890'
const STORE_USERNAME = 'yetiwise'

function assertLocalDatabase() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to seed: this script does not run in production')
  }
  let host = ''
  try {
    host = new URL(process.env.DATABASE_URL).hostname
  } catch {
    // An unreadable URL is not a local one.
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

const dayStart = (daysAgo) => {
  const date = new Date()
  date.setUTCHours(10, 0, 0, 0)
  date.setUTCDate(date.getUTCDate() - daysAgo)
  return date
}

const money = (value) => Math.round(value * 100) / 100

async function ensureUser({ name, email, password, role }) {
  const hash = await bcrypt.hash(password, 10)
  return prisma.user.upsert({
    where: { email },
    update: { name, password: hash, role, emailVerified: true },
    create: { name, email, password: hash, role, emailVerified: true },
  })
}

async function clearStoreHistory(storeId) {
  const products = await prisma.product.findMany({ where: { storeId }, select: { id: true } })
  const productIds = products.map((product) => product.id)
  await prisma.rating.deleteMany({ where: { productId: { in: productIds } } })
  await prisma.stockMovement.deleteMany({ where: { productId: { in: productIds } } })
  await prisma.orderItem.deleteMany({ where: { productId: { in: productIds } } })
  await prisma.order.deleteMany({ where: { storeId } })
  await prisma.offer.deleteMany({ where: { storeId } })
  await prisma.storeVisit.deleteMany({ where: { storeId } })
  await prisma.productVariant.deleteMany({ where: { productId: { in: productIds } } })
  await prisma.productColor.deleteMany({ where: { productId: { in: productIds } } })
  await prisma.product.deleteMany({ where: { storeId } })
}

export async function seedYetiwiseVendor() {
  assertLocalDatabase()
  copyDemoImages()

  const currency = await prisma.currency.findFirstOrThrow({ where: { isDefault: true } })
  await prisma.plan.findUniqueOrThrow({ where: { id: 'business' } })

  const owner = await ensureUser({
    name: 'Yetiwise Owner',
    email: VENDOR_EMAIL,
    password: VENDOR_PASSWORD,
    role: 'VENDOR',
  })

  const buyers = []
  const buyerSeed = [
    ['Asha Rai', 'asha.rai@gocart.local', '12 Lakeside Road', 'Pokhara'],
    ['Bikash Thapa', 'bikash.thapa@gocart.local', '45 Durbar Marg', 'Kathmandu'],
    ['Maya Gurung', 'maya.gurung@gocart.local', '8 New Road', 'Pokhara'],
    ['Rohan Shah', 'rohan.shah@gocart.local', '19 Patan Dhoka', 'Lalitpur'],
    ['Nisha Karki', 'nisha.karki@gocart.local', '3 Chipledhunga', 'Pokhara'],
    ['Suman Adhikari', 'suman.adhikari@gocart.local', '77 Ring Road', 'Kathmandu'],
    ['Priya Sharma', 'priya.sharma@gocart.local', '5 Lakeside', 'Pokhara'],
    ['Kiran Basnet', 'kiran.basnet@gocart.local', '22 Bouddha', 'Kathmandu'],
  ]
  for (const [name, email, street, city] of buyerSeed) {
    const user = await ensureUser({ name, email, password: 'Customer123!', role: 'CUSTOMER' })
    let address = await prisma.address.findFirst({ where: { userId: user.id } })
    if (!address) {
      address = await prisma.address.create({
        data: {
          userId: user.id,
          name,
          email,
          street,
          city,
          state: 'Gandaki',
          zip: '33700',
          country: 'Nepal',
          phone: '9800000000',
        },
      })
    }
    buyers.push({ user, address })
  }

  const staffUser = await ensureUser({
    name: 'Yetiwise Staff',
    email: 'staff.yetiwise@gocart.local',
    password: 'Staff123!',
    role: 'CUSTOMER',
  })

  let store = await prisma.store.findUnique({ where: { username: STORE_USERNAME } })
  if (store && store.userId !== owner.id) {
    throw new Error('Store username yetiwise is already used by another account')
  }
  if (!store) {
    store = await prisma.store.create({
      data: {
        userId: owner.id,
        currencyId: currency.id,
        name: 'Yetiwise',
        username: STORE_USERNAME,
        description: 'Yetiwise is a Pokhara shop for everyday gadgets, clothing, and home goods.',
        address: 'Lakeside Road, Pokhara 33700, Nepal',
        status: 'approved',
        isActive: true,
        logo: '/uploads/demo/happyshop.webp',
        email: VENDOR_EMAIL,
        contact: '+977 9801112233',
        subscription: {
          create: { planId: 'business', status: 'active', currentPeriodEnd: new Date(Date.now() + 60 * DAY) },
        },
      },
    })
  } else {
    await clearStoreHistory(store.id)
    store = await prisma.store.update({
      where: { id: store.id },
      data: {
        name: 'Yetiwise',
        description: 'Yetiwise is a Pokhara shop for everyday gadgets, clothing, and home goods.',
        address: 'Lakeside Road, Pokhara 33700, Nepal',
        status: 'approved',
        isActive: true,
        logo: '/uploads/demo/happyshop.webp',
        email: VENDOR_EMAIL,
        contact: '+977 9801112233',
        currencyId: currency.id,
      },
    })
    await prisma.subscription.upsert({
      where: { storeId: store.id },
      update: { planId: 'business', status: 'active', currentPeriodEnd: new Date(Date.now() + 60 * DAY) },
      create: { storeId: store.id, planId: 'business', status: 'active', currentPeriodEnd: new Date(Date.now() + 60 * DAY) },
    })
  }

  await prisma.staffMember.upsert({
    where: { storeId_email: { storeId: store.id, email: staffUser.email } },
    update: { userId: staffUser.id, role: 'MANAGER', permissions: ROLE_PERMISSIONS.MANAGER, joinedAt: new Date() },
    create: {
      storeId: store.id,
      userId: staffUser.id,
      email: staffUser.email,
      role: 'MANAGER',
      permissions: ROLE_PERMISSIONS.MANAGER,
      joinedAt: new Date(),
    },
  })

  const catalog = [
    { name: 'Trail daypack', description: 'A light daypack for city walks and short hikes.', mrp: 59, price: 45, category: 'Sports & Outdoors', sku: 'YW-001', image: 'product-1.webp', stock: 80, details: { brand: 'Yetiwise', material: 'Nylon', weight: '620 g', dimensions: '45 x 28 x 16 cm', care: 'Wipe clean', inTheBox: 'Daypack, rain cover' } },
    { name: 'Wireless headphones', description: 'Comfortable wireless headphones for daily use.', mrp: 79, price: 59, category: 'Headphones', sku: 'YW-002', image: 'product-4.webp', stock: 70, details: { brand: 'Yetiwise', material: 'ABS plastic', weight: '240 g', dimensions: '18 x 16 x 8 cm', care: 'Keep dry', inTheBox: 'Headphones, USB-C cable, pouch' } },
    { name: 'Smart speaker', description: 'Compact speaker with rich sound for a desk or kitchen.', mrp: 55, price: 39, category: 'Speakers', sku: 'YW-003', image: 'product-2.webp', stock: 64, details: { brand: 'Yetiwise', material: 'Fabric and plastic', weight: '510 g', dimensions: '12 x 12 x 14 cm', care: 'Dust with a dry cloth', inTheBox: 'Speaker, power adapter' } },
    { name: 'Indoor camera', description: 'Indoor security camera with night vision.', mrp: 69, price: 49, category: 'Camera', sku: 'YW-004', image: 'product-6.webp', stock: 50, details: { brand: 'Yetiwise', material: 'Plastic', weight: '180 g', dimensions: '8 x 8 x 11 cm', care: 'Keep the lens clean', inTheBox: 'Camera, mount, USB cable' } },
    { name: 'Desk lamp', description: 'Warm desk lamp with a dimmable head.', mrp: 42, price: 29, category: 'Home & Kitchen', sku: 'YW-005', image: 'product-1.webp', stock: 90, details: { brand: 'Yetiwise', material: 'Aluminium', weight: '780 g', dimensions: '40 x 15 x 15 cm', care: 'Unplug before cleaning', inTheBox: 'Lamp, adapter' } },
    { name: 'Ceramic mug set', description: 'Two stoneware mugs for tea or coffee.', mrp: 28, price: 19, category: 'Home & Kitchen', sku: 'YW-006', image: 'product-8.webp', stock: 120, details: { brand: 'Yetiwise', material: 'Stoneware', weight: '640 g', dimensions: '12 x 9 x 9 cm', care: 'Dishwasher safe', inTheBox: 'Two mugs' } },
    { name: 'Fitness watch', description: 'Everyday watch with step and sleep tracking.', mrp: 89, price: 69, category: 'Watch', sku: 'YW-007', image: 'product-10.webp', stock: 46, details: { brand: 'Yetiwise', material: 'Silicone', weight: '48 g', dimensions: '4 x 4 x 1 cm', care: 'Rinse after sweat', inTheBox: 'Watch, charger' } },
    { name: 'Wireless earbuds', description: 'Pocket earbuds with a charging case.', mrp: 75, price: 55, category: 'Earbuds', sku: 'YW-008', image: 'product-9.webp', stock: 58, details: { brand: 'Yetiwise', material: 'Plastic', weight: '42 g', dimensions: '6 x 5 x 3 cm', care: 'Keep the case dry', inTheBox: 'Earbuds, case, cable' } },
    { name: 'Everyday hoodie', description: 'Soft hoodie for cool mornings.', mrp: 48, price: 36, category: 'Clothing', sku: 'YW-009', image: 'product-3.webp', stock: 0, sizes: ['S', 'M', 'L', 'XL'], colors: [{ name: 'Black', hex: '#111827', image: 'product-3.webp' }, { name: 'Green', hex: '#16A34A', image: 'product-5.webp' }], details: { brand: 'Yetiwise', material: 'Cotton blend', weight: '480 g', dimensions: 'Regular fit', care: 'Machine wash cold', inTheBox: 'Hoodie' } },
    { name: 'City sneakers', description: 'Cushioned sneakers for daily wear.', mrp: 72, price: 54, category: 'Shoes', sku: 'YW-010', image: 'product-7.webp', stock: 0, sizes: ['39', '40', '41', '42', '43'], colors: [{ name: 'White', hex: '#F8FAFC', image: 'product-7.webp' }, { name: 'Navy', hex: '#1E3A8A', image: 'product-11.webp' }], details: { brand: 'Yetiwise', material: 'Mesh and rubber', weight: '620 g', dimensions: 'Standard fit', care: 'Wipe with a damp cloth', inTheBox: 'Pair of sneakers' } },
    { name: 'Travel bottle', description: 'Insulated bottle that keeps drinks cold.', mrp: 24, price: 16, category: 'Sports & Outdoors', sku: 'YW-011', image: 'product-12.webp', stock: 8, lowStockThreshold: 10, details: { brand: 'Yetiwise', material: 'Stainless steel', weight: '310 g', dimensions: '27 x 7 x 7 cm', care: 'Hand wash', inTheBox: 'Bottle, lid' } },
    { name: 'Notebook set', description: 'Three ruled notebooks for work notes.', mrp: 18, price: 12, category: 'Books & Media', sku: 'YW-012', image: 'product-5.webp', stock: 100, details: { brand: 'Yetiwise', material: 'Paper', weight: '420 g', dimensions: '21 x 14 x 2 cm', care: 'Keep dry', inTheBox: 'Three notebooks' } },
  ]

  const products = []
  for (const item of catalog) {
    const product = await prisma.product.create({
      data: {
        storeId: store.id,
        name: item.name,
        description: item.description,
        mrp: item.mrp,
        price: item.price,
        category: item.category,
        sku: item.sku,
        images: [`/uploads/demo/${item.image}`],
        quantity: item.stock,
        lowStockThreshold: item.lowStockThreshold ?? 5,
        published: true,
        sizes: item.sizes || [],
        details: item.details,
      },
    })
    const variants = []
    if (item.colors) {
      for (const [position, color] of item.colors.entries()) {
        const savedColor = await prisma.productColor.create({
          data: { productId: product.id, name: color.name, hex: color.hex, images: [`/uploads/demo/${color.image}`], position },
        })
        for (const size of item.sizes) {
          variants.push(await prisma.productVariant.create({
            data: { productId: product.id, colorId: savedColor.id, size, quantity: 12 },
          }))
        }
      }
      const quantity = variants.reduce((sum, variant) => sum + variant.quantity, 0)
      await prisma.product.update({ where: { id: product.id }, data: { quantity } })
      product.quantity = quantity
    }
    products.push({ ...product, variants, colors: item.colors || [] })
    await prisma.stockMovement.create({
      data: {
        productId: product.id,
        type: 'ADJUSTMENT',
        change: product.quantity,
        quantityAfter: product.quantity,
        createdAt: dayStart(61),
      },
    })
  }

  const lamp = products.find((product) => product.sku === 'YW-005')
  const offer = await prisma.offer.create({
    data: {
      storeId: store.id,
      productId: lamp.id,
      name: 'Lamp weeks',
      type: 'PERCENT',
      value: 15,
      startsAt: dayStart(60),
      endsAt: new Date(Date.now() + 20 * DAY),
      isActive: true,
    },
  })

  const stock = new Map(products.map((product) => [product.id, product.quantity]))
  const variantStock = new Map(products.flatMap((product) => product.variants.map((variant) => [variant.id, variant.quantity])))
  let orderCount = 0
  let reviewCount = 0

  for (let daysAgo = 59; daysAgo >= 0; daysAgo -= 1) {
    const weekend = [0, 6].includes(dayStart(daysAgo).getUTCDay())
    const dailyOrders = daysAgo % 9 === 0 ? 1 : weekend ? 4 : 2 + (daysAgo % 3 === 0 ? 1 : 0)
    for (let n = 0; n < dailyOrders; n += 1) {
      const buyer = buyers[(daysAgo + n) % buyers.length]
      const product = products[(daysAgo * 3 + n) % products.length]
      const variant = product.variants.length ? product.variants[(daysAgo + n) % product.variants.length] : null
      const available = variant ? variantStock.get(variant.id) : stock.get(product.id)
      if (available < 1) continue

      const quantity = available > 2 && n === 0 ? 2 : 1
      const sold = Math.min(quantity, available)
      const onOffer = product.id === lamp.id
      const original = product.price
      const sale = onOffer ? money(original * 0.85) : original
      const subtotal = money(original * sold)
      const offerDiscount = onOffer ? money((original - sale) * sold) : 0
      const total = money(subtotal - offerDiscount)
      const createdAt = new Date(dayStart(daysAgo).getTime() + n * 3 * 60 * 60 * 1000)

      let status = 'DELIVERED'
      if (daysAgo <= 1) status = n % 2 === 0 ? 'ORDER_PLACED' : 'PROCESSING'
      else if (daysAgo <= 4) status = n % 2 === 0 ? 'SHIPPED' : 'PROCESSING'
      else if (daysAgo <= 8) status = n === 0 ? 'SHIPPED' : 'DELIVERED'
      if (daysAgo > 10 && daysAgo % 11 === 0 && n === 0) status = 'CANCELLED'

      const colorRow = variant ? await prisma.productColor.findUnique({ where: { id: variant.colorId } }) : null

      const order = await prisma.order.create({
        data: {
          userId: buyer.user.id,
          storeId: store.id,
          addressId: buyer.address.id,
          paymentMethod: n % 5 === 0 ? 'STRIPE' : 'COD',
          isPaid: status === 'DELIVERED' || n % 5 === 0,
          status,
          createdAt,
          updatedAt: createdAt,
          currencyCode: currency.code,
          currencySymbol: currency.symbol,
          currencyDecimalPlaces: currency.decimalPlaces,
          currencyLocale: currency.locale,
          subtotal,
          offerDiscount,
          couponDiscount: 0,
          total,
          offers: onOffer ? [{ id: offer.id, name: offer.name, type: offer.type, value: offer.value, productId: lamp.id }] : [],
          orderItems: {
            create: [{
              productId: product.id,
              quantity: sold,
              price: sale,
              originalPrice: original,
              ...(onOffer ? { offer: { id: offer.id, name: offer.name, type: offer.type, value: offer.value } } : {}),
              ...(variant ? { variantId: variant.id, color: colorRow?.name, size: variant.size, image: colorRow?.images[0] } : {}),
            }],
          },
        },
      })
      orderCount += 1
      if (onOffer) await prisma.offer.update({ where: { id: offer.id }, data: { usedCount: { increment: 1 } } })

      const nextProductQty = stock.get(product.id) - sold
      stock.set(product.id, nextProductQty)
      if (variant) variantStock.set(variant.id, variantStock.get(variant.id) - sold)
      await prisma.product.update({ where: { id: product.id }, data: { quantity: nextProductQty } })
      if (variant) await prisma.productVariant.update({ where: { id: variant.id }, data: { quantity: variantStock.get(variant.id) } })
      await prisma.stockMovement.create({
        data: {
          productId: product.id,
          orderId: order.id,
          type: 'SALE',
          change: -sold,
          quantityAfter: nextProductQty,
          variant: variant ? [colorRow?.name, variant.size].filter(Boolean).join(' / ') : null,
          createdAt,
        },
      })

      if (status === 'CANCELLED') {
        const restored = nextProductQty + sold
        stock.set(product.id, restored)
        if (variant) variantStock.set(variant.id, variantStock.get(variant.id) + sold)
        await prisma.product.update({ where: { id: product.id }, data: { quantity: restored } })
        if (variant) await prisma.productVariant.update({ where: { id: variant.id }, data: { quantity: variantStock.get(variant.id) } })
        await prisma.stockMovement.create({
          data: {
            productId: product.id,
            orderId: order.id,
            type: 'CANCEL_RESTOCK',
            change: sold,
            quantityAfter: restored,
            variant: variant ? [colorRow?.name, variant.size].filter(Boolean).join(' / ') : null,
            createdAt: new Date(createdAt.getTime() + 6 * 60 * 60 * 1000),
          },
        })
      }

      if (status === 'DELIVERED' && (daysAgo + n) % 3 === 0) {
        await prisma.rating.create({
          data: {
            userId: buyer.user.id,
            productId: product.id,
            orderId: order.id,
            rating: 3 + ((daysAgo + n) % 3),
            review: `${product.name} arrived as described and works well.`,
            createdAt: new Date(createdAt.getTime() + 2 * DAY),
            ...((daysAgo + n) % 6 === 0 ? { reply: 'Thank you for shopping with Yetiwise.', repliedAt: new Date(createdAt.getTime() + 3 * DAY) } : {}),
          },
        })
        reviewCount += 1
      }
    }
  }

  const visits = []
  for (let daysAgo = 59; daysAgo >= 0; daysAgo -= 1) {
    const day = dayStart(daysAgo)
    day.setUTCHours(0, 0, 0, 0)
    const visitors = 8 + (daysAgo % 7) + (daysAgo < 14 ? 4 : 0)
    for (let v = 0; v < visitors; v += 1) {
      const visitorId = `yw-${daysAgo}-${v}`
      visits.push({ storeId: store.id, visitorId, day, productId: null })
      if (v % 2 === 0) {
        visits.push({ storeId: store.id, visitorId, day, productId: products[v % products.length].id })
      }
    }
  }
  await prisma.storeVisit.createMany({ data: visits })

  const bottle = products.find((product) => product.sku === 'YW-011')
  const bottleQty = stock.get(bottle.id)
  if (bottleQty !== 6) {
    await prisma.product.update({ where: { id: bottle.id }, data: { quantity: 6 } })
    await prisma.stockMovement.create({
      data: { productId: bottle.id, type: 'ADJUSTMENT', change: 6 - bottleQty, quantityAfter: 6, createdAt: new Date() },
    })
  }

  return { store: store.username, orders: orderCount, reviews: reviewCount, products: products.length, visits: visits.length }
}

const ranDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (ranDirectly) {
  seedYetiwiseVendor()
    .then((result) => {
      console.log('Seeded Yetiwise vendor')
      console.log(`Vendor   ${VENDOR_EMAIL} / ${VENDOR_PASSWORD}`)
      console.log(`Store    /b/${result.store}`)
      console.log(`Products ${result.products}, orders ${result.orders}, reviews ${result.reviews}, visits ${result.visits}`)
    })
    .catch((error) => {
      console.error(error)
      process.exit(1)
    })
    .finally(async () => {
      await prisma.$disconnect()
    })
}
