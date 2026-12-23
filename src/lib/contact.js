import { prisma } from './prisma.js'
import { email, optionalLink, optionalText } from './validate.js'

const SOCIAL = { facebook: 'Facebook', instagram: 'Instagram', twitter: 'X (Twitter)', linkedin: 'LinkedIn' }
const FIELDS = ['email', 'phone', 'address', ...Object.keys(SOCIAL)]

// Empty fields are empty strings, and are not shown anywhere.
export async function getContact() {
  const record = await prisma.siteContact.findUnique({ where: { id: 'default' } })
  return Object.fromEntries(FIELDS.map((name) => [name, record?.[name] ?? '']))
}

export async function saveContact(body) {
  const data = {
    email: body.email ? email(body.email) : '',
    phone: optionalText(body.phone, 'Phone', 40) ?? '',
    address: optionalText(body.address, 'Address', 300) ?? '',
    ...Object.fromEntries(Object.entries(SOCIAL).map(([name, label]) => [name, optionalLink(body[name], `${label} link`) ?? ''])),
  }
  await prisma.siteContact.upsert({ where: { id: 'default' }, create: data, update: data })
  return getContact()
}
