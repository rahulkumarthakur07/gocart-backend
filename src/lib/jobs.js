// What has to happen without anybody asking. The host may run several processes of this API: each
// job is safe to run in all of them at once.
import { sweepPayments } from './payments.js'
import { sweepShipments } from './shipments.js'

const EVERY = 60 * 1000

export function startJobs() {
  let busy = false
  const timer = setInterval(async () => {
    if (busy) return
    busy = true
    for (const job of [sweepPayments, sweepShipments]) await job().catch((error) => console.error(`[Yetiwize ${job.name}]`, error.message))
    busy = false
  }, EVERY)
  timer.unref()
}
