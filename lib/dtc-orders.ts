import type { Db, WithoutId } from 'mongodb'
import { ObjectId } from 'mongodb'
import { startOfDay } from 'date-fns'

export const DTC_ORDERS_COLLECTION = 'dtc_orders'

export type OrderStatus = 'fulfilled' | 'processing' | 'pending_payment'
export type PaymentMethod =
  | 'cash'
  | 'momo'
  | 'card'
  | 'bank_transfer'
  | 'pay_on_delivery'

export type DtcOrderItem = {
  sku?: string
  /** `dtc_inventory` row id when the line is tied to DTC stock (picker or resolved SKU). */
  inventoryItemId?: string
  name: string
  qty: number
  unitPrice: number
  /** Amount off this line. Capped at qty × unit price when the order is saved. */
  discountGhs?: number
}

/** Line discount that cannot exceed qty × unit price. */
export function lineDiscountGhs(item: Pick<DtcOrderItem, 'qty' | 'unitPrice' | 'discountGhs'>): number {
  const gross = Math.max(0, item.qty * item.unitPrice)
  const raw = Number(item.discountGhs)
  if (!Number.isFinite(raw) || raw <= 0 || gross <= 0) return 0
  return Math.min(gross, raw)
}

/**
 * Caps each line discount. When any line has a discount, that sum is the order discount.
 * Older orders keep a single order-level discount.
 */
export function normalizePricedItems(
  items: DtcOrderItem[],
  orderDiscountGhs?: number | null,
): { items: DtcOrderItem[]; discountGhs: number; subtotal: number; totalAmount: number } {
  const priced = items.map((item) => {
    const discount = lineDiscountGhs(item)
    const { discountGhs: _drop, ...rest } = item
    return discount > 0 ? { ...rest, discountGhs: discount } : rest
  })
  const subtotal = priced.reduce((sum, item) => sum + item.qty * item.unitPrice, 0)
  const lineSum = priced.reduce((sum, item) => sum + (item.discountGhs ?? 0), 0)
  const fallback = Number(orderDiscountGhs)
  const discount =
    lineSum > 0
      ? Math.min(subtotal, lineSum)
      : Math.max(0, Math.min(subtotal, Number.isFinite(fallback) ? fallback : 0))
  return {
    items: priced,
    discountGhs: discount,
    subtotal,
    totalAmount: Math.max(0, subtotal - discount),
  }
}

export type DtcOrderDoc = {
  _id: ObjectId
  orderNumber: string
  customer: string
  /** Buyer contact on the order (optional; may differ from Customer Intelligence rows). */
  customerPhone?: string
  customerEmail?: string
  customerLocation?: string
  channel: string
  paymentMethod: PaymentMethod
  items: DtcOrderItem[]
  discountGhs?: number
  totalAmount: number
  currency: 'GHS'
  status: OrderStatus
  orderedAt: Date
  createdAt: Date
}

export type DtcOrderJson = {
  id: string
  orderNumber: string
  customer: string
  customerPhone: string
  customerEmail: string
  customerLocation: string
  channel: string
  paymentMethod: PaymentMethod
  items: DtcOrderItem[]
  discountGhs: number
  totalAmount: number
  currency: 'GHS'
  status: OrderStatus
  orderedAt: string
  createdAt: string
}

export function serializeOrder(doc: DtcOrderDoc): DtcOrderJson {
  return {
    id: doc._id.toHexString(),
    orderNumber: doc.orderNumber,
    customer: doc.customer,
    customerPhone: String(doc.customerPhone ?? ''),
    customerEmail: String(doc.customerEmail ?? ''),
    customerLocation: String(doc.customerLocation ?? ''),
    channel: doc.channel,
    paymentMethod: doc.paymentMethod,
    items: doc.items,
    discountGhs: Number.isFinite(doc.discountGhs as number) ? (doc.discountGhs as number) : 0,
    totalAmount: doc.totalAmount,
    currency: doc.currency,
    status: doc.status,
    orderedAt: doc.orderedAt.toISOString(),
    createdAt: doc.createdAt.toISOString(),
  }
}

function ordersCollection(db: Db) {
  return db.collection<WithoutId<DtcOrderDoc>>(DTC_ORDERS_COLLECTION)
}

export async function listDtcOrders(db: Db): Promise<DtcOrderDoc[]> {
  const rows = await ordersCollection(db)
    .find({})
    .sort({ createdAt: -1 })
    .limit(5000)
    .toArray()
  return rows.map((r) => r as DtcOrderDoc)
}

export async function getDtcOrderById(db: Db, id: ObjectId): Promise<DtcOrderDoc | null> {
  const doc = await ordersCollection(db).findOne({ _id: id })
  return doc ? (doc as DtcOrderDoc) : null
}

function newOrderNumber(): string {
  return `DTC-${Date.now().toString(36).toUpperCase()}`
}

export type CreateDtcOrderInput = {
  customer: string
  customerPhone?: string
  customerEmail?: string
  customerLocation?: string
  channel: string
  paymentMethod: PaymentMethod
  items: DtcOrderItem[]
  discountGhs?: number
  status?: OrderStatus
  orderedAt?: Date
}

export async function createDtcOrder(
  db: Db,
  input: CreateDtcOrderInput,
): Promise<DtcOrderDoc> {
  const priced = normalizePricedItems(input.items, input.discountGhs)
  const phone = (input.customerPhone ?? '').trim().slice(0, 40)
  const email = (input.customerEmail ?? '').trim().slice(0, 200)
  const location = (input.customerLocation ?? '').trim().slice(0, 200)
  const doc: WithoutId<DtcOrderDoc> = {
    orderNumber: newOrderNumber(),
    customer: input.customer.trim(),
    ...(phone ? { customerPhone: phone } : {}),
    ...(email ? { customerEmail: email } : {}),
    ...(location ? { customerLocation: location } : {}),
    channel: input.channel,
    paymentMethod: input.paymentMethod,
    items: priced.items,
    discountGhs: priced.discountGhs > 0 ? priced.discountGhs : undefined,
    totalAmount: priced.totalAmount,
    currency: 'GHS',
    status: input.status ?? 'processing',
    orderedAt: input.orderedAt ?? new Date(),
    createdAt: new Date(),
  }
  const res = await ordersCollection(db).insertOne(doc)
  return { _id: res.insertedId, ...doc }
}

export async function deleteDtcOrder(db: Db, id: ObjectId): Promise<boolean> {
  const res = await ordersCollection(db).deleteOne({ _id: id })
  return res.deletedCount === 1
}

export type UpdateDtcOrderInput = Partial<{
  customer: string
  customerPhone: string
  customerEmail: string
  customerLocation: string
  channel: string
  paymentMethod: PaymentMethod
  items: DtcOrderItem[]
  discountGhs: number | null
  status: OrderStatus
  orderedAt: Date
}>

export async function updateDtcOrder(
  db: Db,
  id: ObjectId,
  patch: UpdateDtcOrderInput,
): Promise<DtcOrderDoc | null> {
  const $set: Record<string, unknown> = {}

  if (patch.customer !== undefined) $set.customer = patch.customer.trim()
  if (patch.customerPhone !== undefined) {
    const p = patch.customerPhone.trim().slice(0, 40)
    if (p) $set.customerPhone = p
    else $set.customerPhone = ''
  }
  if (patch.customerEmail !== undefined) {
    const em = patch.customerEmail.trim().slice(0, 200)
    if (em) $set.customerEmail = em
    else $set.customerEmail = ''
  }
  if (patch.customerLocation !== undefined) {
    const loc = patch.customerLocation.trim().slice(0, 200)
    if (loc) $set.customerLocation = loc
    else $set.customerLocation = ''
  }
  if (patch.channel !== undefined) $set.channel = patch.channel
  if (patch.paymentMethod !== undefined) $set.paymentMethod = patch.paymentMethod
  if (patch.status !== undefined) $set.status = patch.status
  if (patch.orderedAt !== undefined) $set.orderedAt = patch.orderedAt

  let recomputeTotals = false
  if (patch.items !== undefined) {
    $set.items = patch.items
    recomputeTotals = true
  }
  if (patch.discountGhs !== undefined) {
    $set.discountGhs = patch.discountGhs ?? undefined
    recomputeTotals = true
  }

  if (Object.keys($set).length === 0) return null

  if (recomputeTotals) {
    const existing = await ordersCollection(db).findOne({ _id: id })
    if (!existing) return null
    const items = (patch.items ?? (existing as DtcOrderDoc).items) as DtcOrderItem[]
    const discountInput =
      patch.discountGhs === undefined
        ? (existing as DtcOrderDoc).discountGhs ?? 0
        : patch.discountGhs ?? 0
    const priced = normalizePricedItems(items, discountInput)
    $set.items = priced.items
    $set.discountGhs = priced.discountGhs > 0 ? priced.discountGhs : undefined
    $set.totalAmount = priced.totalAmount
  }

  const res = await ordersCollection(db).findOneAndUpdate(
    { _id: id },
    { $set },
    { returnDocument: 'after' },
  )
  return res as DtcOrderDoc | null
}

export function computeOrderStats(
  orders: Pick<DtcOrderDoc, 'orderedAt' | 'totalAmount' | 'status'>[],
) {
  const start = startOfDay(new Date())
  let ordersToday = 0
  let awaitingFulfillment = 0
  let sum = 0
  for (const o of orders) {
    if (o.orderedAt >= start) ordersToday += 1
    if (o.status === 'processing' || o.status === 'pending_payment') {
      awaitingFulfillment += 1
    }
    sum += o.totalAmount
  }
  const avgOrderValue = orders.length === 0 ? 0 : sum / orders.length
  return {
    ordersToday,
    avgOrderValue,
    awaitingFulfillment,
  }
}

export function formatGhs(amount: number | null | undefined): string {
  const n = typeof amount === 'number' ? amount : Number(amount)
  if (!Number.isFinite(n)) return '—'
  return `GHS ${n.toLocaleString('en-GH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`
}
