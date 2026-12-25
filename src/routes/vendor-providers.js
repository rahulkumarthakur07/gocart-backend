import { AppError, asyncHandler } from '../lib/http.js'
import { countTry } from '../lib/limits.js'
import { sendList } from '../lib/lists.js'
import { paymentList, recheckPayment, refundPayment, shareList } from '../lib/payments.js'
import { removeStoreAccount, saveStoreAccount, storeAccounts, testStoreAccount } from '../lib/provider-accounts.js'
import { bookShipment, cancelShipment, courierPlaces, refreshShipment, storeCouriers } from '../lib/shipments.js'
import { can, ownerOnly } from '../lib/staff.js'
import { getOrder } from '../lib/vendor/orders.js'

const CATEGORIES = ['payments', 'shipping']

// The store's own accounts for payments and couriers, for its owner only, and its parcels. The store
// is always the one of the session.
export function addProviderRoutes(router) {
  const category = (req) => {
    if (!CATEGORIES.includes(req.params.category)) throw new AppError(404, 'Provider not found')
    return req.params.category
  }
  router.get('/providers/:category', ownerOnly, asyncHandler(async (req, res) => res.json({ providers: await storeAccounts(req.store.id, category(req)) })))
  router.put('/providers/:category/:key', ownerOnly, asyncHandler(async (req, res) => {
    await countTry(['provider-save', req.store.id], 30, 60)
    res.json(await saveStoreAccount(req.store.id, req.params.key, category(req), req.body))
  }))
  router.post('/providers/:category/:key/test', ownerOnly, asyncHandler(async (req, res) => {
    await countTry(['provider-test', req.store.id], 30, 60)
    res.json(await testStoreAccount(req.store.id, req.params.key, category(req)))
  }))
  router.delete('/providers/:category/:key', ownerOnly, asyncHandler(async (req, res) => res.json(await removeStoreAccount(req.store.id, req.params.key, category(req)))))

  // Its part of every online payment, and the payments to its own account.
  router.get('/payments', ownerOnly, asyncHandler((req, res) => sendList(req, res, shareList(req.store.id))))
  router.get('/payments/own', ownerOnly, asyncHandler((req, res) => sendList(req, res, paymentList({ storeId: req.store.id }))))
  router.post('/payments/:id/check', ownerOnly, asyncHandler(async (req, res) => res.json(await recheckPayment({ id: req.params.id, storeId: req.store.id }))))
  router.post('/payments/:id/refund', ownerOnly, asyncHandler(async (req, res) => res.json(await refundPayment({ id: req.params.id, storeId: req.store.id }, req.body, req.user.name))))

  const ship = can('orders.write', 'shipping.write')
  router.get('/couriers', ship, asyncHandler(async (req, res) => res.json({ couriers: await storeCouriers(req.store.id) })))
  router.get('/couriers/:key/places', ship, asyncHandler(async (req, res) => res.json({ places: await courierPlaces(req.params.key, req.store.id) })))
  router.post('/orders/:id/shipment', ship, asyncHandler(async (req, res) => {
    await bookShipment(req.store, req.params.id, req.body)
    res.status(201).json(await getOrder(req, req.params.id))
  }))
  router.post('/orders/:id/shipment/refresh', ship, asyncHandler(async (req, res) => {
    await countTry(['parcel-refresh', req.store.id], 120, 60)
    await refreshShipment(req.store.id, req.params.id)
    res.json(await getOrder(req, req.params.id))
  }))
  router.delete('/orders/:id/shipment', ship, asyncHandler(async (req, res) => {
    await cancelShipment(req.store.id, req.params.id)
    res.json(await getOrder(req, req.params.id))
  }))
}
