// Seeded plan definitions. The Plan table is what the API reads at runtime.
// The multivendor_saas and staff migrations write the same values. null means unlimited.
export const STARTER_PLAN_ID = 'starter'

export const PLANS = [
  {
    id: STARTER_PLAN_ID,
    name: 'Starter',
    description: 'Open your store and start selling.',
    price: 0,
    sortOrder: 1,
    maxProducts: 20,
    maxActiveOffers: 1,
    maxStaff: 1,
    inventoryAlerts: false,
    salesReports: false,
    advancedReports: false,
    priorityListing: false,
  },
  {
    id: 'growth',
    name: 'Growth',
    description: 'For stores with a growing catalog.',
    price: 19,
    sortOrder: 2,
    maxProducts: 200,
    maxActiveOffers: 20,
    maxStaff: 5,
    inventoryAlerts: true,
    salesReports: true,
    advancedReports: false,
    priorityListing: false,
  },
  {
    id: 'business',
    name: 'Business',
    description: 'For high-volume sellers.',
    price: 49,
    sortOrder: 3,
    maxProducts: null,
    maxActiveOffers: null,
    maxStaff: 25,
    inventoryAlerts: true,
    salesReports: true,
    advancedReports: true,
    priorityListing: true,
  },
]
