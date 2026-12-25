// What admins did, for /admin/activity. Never put a secret or a whole request in here.
import { prisma } from './prisma.js'

export const ACTIONS = {
  'user.admin': 'Admin access',
  'user.suspended': 'Suspended accounts',
  'user.plus': 'Plus membership',
  'store.status': 'Store approval',
  'store.active': 'Store on or off',
  'subscription.changed': 'Subscriptions',
  'product.unpublished': 'Products taken down',
  'offer.paused': 'Offers paused',
  'order.cancelled': 'Orders cancelled',
  'review.deleted': 'Reviews deleted',
  'coupon.created': 'Coupons added',
  'coupon.changed': 'Coupons changed',
  'coupon.deleted': 'Coupons deleted',
  'newsletter.removed': 'Newsletter addresses removed',
  'vendor.impersonated': 'Working in a store',
  'ticket.changed': 'Support tickets',
  'settings.changed': 'Settings',
  'payment.refunded': 'Payments refunded',
  'payment.settled': 'Payments passed on',
}

// With a transaction as `client` the entry stands or falls with the change.
export const logAdmin = ({ user }, action, target, detail = '', client = prisma) =>
  client.adminEvent.create({ data: { actorId: user.id, actor: user.name, action, target: String(target).slice(0, 200), detail: String(detail).slice(0, 300) } })
