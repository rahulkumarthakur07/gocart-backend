import { PrismaClient } from '@prisma/client'
import bcrypt from 'bcryptjs'

const prisma = new PrismaClient()

const password = async (value) => bcrypt.hash(value, 10)

async function main() {
  await prisma.rating.deleteMany()
  await prisma.orderItem.deleteMany()
  await prisma.order.deleteMany()
  await prisma.address.deleteMany()
  await prisma.product.deleteMany()
  await prisma.store.deleteMany()
  await prisma.coupon.deleteMany()
  await prisma.otpCode.deleteMany()
  await prisma.smtpSettings.deleteMany()
  await prisma.user.deleteMany()

  const admin = await prisma.user.create({
    data: {
      name: 'GoCart Admin',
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
      name: 'GoCart Customer',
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
      name: 'Happy Shop',
      username: 'happyshop',
      description:
        'At Happy Shop, we believe shopping should be simple, smart, and satisfying.',
      address: '3rd Floor, Happy Shop, New Building, 123 street, NY, US',
      status: 'approved',
      isActive: true,
      logo: '',
      email: 'happyshop@example.com',
      contact: '+0 123456789',
    },
  })

  const techBazaar = await prisma.store.create({
    data: {
      userId: techOwner.id,
      name: 'Tech Bazaar',
      username: 'techbazaar',
      description: 'Tech Bazaar — gadgets, accessories, and everyday electronics.',
      address: '123 Maplewood Drive Springfield, IL 62704 USA',
      status: 'approved',
      isActive: true,
      logo: '',
      email: 'techbazaar@example.com',
      contact: '+0 1234567890',
    },
  })

  await prisma.store.create({
    data: {
      userId: pendingOwner.id,
      name: 'Pending Gadgets',
      username: 'pending-gadgets',
      description: 'Waiting for admin approval.',
      address: '12 Market Street, NY, US',
      status: 'pending',
      isActive: false,
      logo: '',
      email: 'pending@example.com',
      contact: '+0 1111111111',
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
    },
    {
      name: 'Smart speaker gray',
      description: 'Compact smart speaker with rich sound.',
      mrp: 50,
      price: 29,
      category: 'Speakers',
      storeId: happyShop.id,
    },
    {
      name: 'Wireless headphones',
      description: 'Comfortable wireless headphones for daily use.',
      mrp: 50,
      price: 29,
      category: 'Headphones',
      storeId: techBazaar.id,
    },
    {
      name: 'Apple Smart Watch',
      description: 'Smart watch with fitness tracking.',
      mrp: 60,
      price: 29,
      category: 'Watch',
      storeId: techBazaar.id,
    },
  ]

  for (const product of products) {
    await prisma.product.create({
      data: { ...product, images: [], inStock: true },
    })
  }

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
      name: 'GoCart Customer',
      email: customer.email,
      street: '123 Main St',
      city: 'New York',
      state: 'NY',
      zip: '10001',
      country: 'USA',
      phone: '1234567890',
    },
  })

  console.log('Seeded GoCart database')
  console.log('Admin    admin@gocart.local / Admin123!')
  console.log('Vendor   happyshop@gocart.local / Vendor123!')
  console.log('Vendor   techbazaar@gocart.local / Vendor123!')
  console.log('Pending  pending@gocart.local / Vendor123!')
  console.log('Customer customer@gocart.local / Customer123!')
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
