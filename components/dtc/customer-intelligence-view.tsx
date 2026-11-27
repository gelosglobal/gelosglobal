'use client'

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { format, parseISO, subDays, subMonths } from 'date-fns'
import type { LucideIcon } from 'lucide-react'
import {
  Banknote,
  Download,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShoppingCart,
  SlidersHorizontal,
  Trash2,
  TrendingUp,
  Users,
  Wallet,
} from 'lucide-react'
import { toast } from 'sonner'
import * as XLSX from 'xlsx'
import { DtcPageHeader } from '@/components/dtc/dtc-page-header'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { cn } from '@/lib/utils'
import { formatGhs, type PaymentMethod } from '@/lib/dtc-orders'
import { resolveDtcCustomerIntelLedgerOrderedAtIso } from '@/lib/dtc-customer-intelligence-ledger'
import { DtcOrderCustomerField, type DtcOrderCustomerSearchHit } from '@/components/dtc/dtc-order-customer-field'
import {
  applyInventoryPick,
  draftLineDiscountInvalid,
  draftLineMoney,
  DtcOrderLineItemFields,
  emptyDraftItem,
  INV_PICK_CUSTOM,
  inventoryItemIdForOrderPayload,
  normalizeDtcInventoryPickerRows,
  type DtcInventoryPickerRow,
  type DtcOrderLineDraftItem,
} from '@/components/dtc/dtc-order-line-item-fields'

export type CustomerSegment = 'High LTV' | 'At risk' | 'New (30d)' | 'Core'

/** Must match `app/api/dtc/customers/reset/route.ts`. */
const CLEAR_DTC_CUSTOMERS_CONFIRM = 'CLEAR_ALL_DTC_CUSTOMERS'

export type CustomerIntelLedgerRow = {
  id: string
  orderedAt: string | null
  /** From API serialization — fallback when `orderedAt` is null (never client “today”). */
  createdAt?: string
  updatedAt?: string
  orderNumber: string
  itemsOrdered: string
  items?: Array<{
    sku?: string
    inventoryItemId?: string
    name: string
    qty: number
    unitPrice: number
    discountGhs?: number
  }>
  /**
   * When this row mirrors `dtc_orders` (deduped ledger + engine merge), the Mongo `_id` of the
   * canonical order so edits hit `/api/dtc/orders/:id` (inventory + mirror), not only the ledger.
   */
  engineMongoOrderId?: string
  customerName: string
  phoneNumber: string
  location: string
  riderAssigned: string
  amountToCollectGhs: number
  cashCollectedGhs: number
  momoCollectedGhs: number
  paystackCollectedGhs: number
  totalCollectedGhs: number
  paymentMethod: string
  deliveryStatus: string
  remarks: string
  additionalRemarks: string
}

function ledgerRowUtcMs(r: CustomerIntelLedgerRow): number {
  return new Date(
    resolveDtcCustomerIntelLedgerOrderedAtIso({
      orderedAt: r.orderedAt,
      createdAt: r.createdAt ?? '',
      updatedAt: r.updatedAt ?? '',
    }),
  ).getTime()
}

function ledgerRowDateYmd(r: CustomerIntelLedgerRow): string {
  return resolveDtcCustomerIntelLedgerOrderedAtIso({
    orderedAt: r.orderedAt,
    createdAt: r.createdAt ?? '',
    updatedAt: r.updatedAt ?? '',
  }).slice(0, 10)
}

const DELIVERY_STATUS_NONE = '__none__'

function mapCiPaymentLabelToDtcOrderPaymentMethod(raw: string): PaymentMethod {
  const t = raw.trim().toLowerCase()
  if (!t) return 'pay_on_delivery'
  if (t.includes('momo') || t.includes('mobile money')) return 'momo'
  if (t.includes('cash')) return 'cash'
  if (t.includes('card')) return 'card'
  if (t.includes('bank') || t.includes('transfer')) return 'bank_transfer'
  return 'pay_on_delivery'
}

const DELIVERY_STATUS_OPTIONS = [
  { value: DELIVERY_STATUS_NONE, label: 'Not set' },
  { value: 'Fulfilled', label: 'Fulfilled' },
  { value: 'Processing', label: 'Processing' },
  { value: 'Pending payment', label: 'Pending payment' },
  { value: 'Out for delivery', label: 'Out for delivery' },
  { value: 'Cancelled', label: 'Cancelled' },
  { value: 'Returned', label: 'Returned' },
] as const

function deliveryStatusToSelectValue(raw: string): string {
  const v = String(raw ?? '').trim()
  if (!v) return DELIVERY_STATUS_NONE
  const direct = DELIVERY_STATUS_OPTIONS.find(
    (o) => o.value !== DELIVERY_STATUS_NONE && o.value.toLowerCase() === v.toLowerCase(),
  )
  if (direct) return direct.value
  const lower = v.toLowerCase().replace(/_/g, ' ')
  if (lower === 'fulfilled') return 'Fulfilled'
  if (lower === 'processing') return 'Processing'
  if (lower.includes('pending')) return 'Pending payment'
  return DELIVERY_STATUS_NONE
}

function mapDeliveryLabelToOrderStatus(
  label: string,
): 'fulfilled' | 'processing' | 'pending_payment' | undefined {
  if (!label.trim() || label === DELIVERY_STATUS_NONE) return undefined
  const t = label.trim().toLowerCase()
  if (t.includes('fulfill')) return 'fulfilled'
  if (t.includes('pending')) return 'pending_payment'
  if (t.includes('process')) return 'processing'
  return undefined
}

function deliveryStatusBadge(value: string) {
  const v = String(value ?? '').trim()
  if (!v || v === DELIVERY_STATUS_NONE) return <Badge variant="outline">—</Badge>
  const key = v.toLowerCase()
  if (key.includes('fulfill')) return <Badge className="bg-emerald-600 hover:bg-emerald-600">{v}</Badge>
  if (key.includes('process')) return <Badge variant="secondary">{v}</Badge>
  if (key.includes('out')) return <Badge className="bg-blue-600 hover:bg-blue-600">{v}</Badge>
  if (key.includes('return')) return <Badge className="bg-amber-600 hover:bg-amber-600">{v}</Badge>
  if (key.includes('cancel')) return <Badge variant="destructive">{v}</Badge>
  return <Badge variant="outline">{v}</Badge>
}

type OrdersEngineOrderRow = {
  id: string
  orderNumber: string
  customer: string
  customerPhone?: string
  customerLocation?: string
  paymentMethod?: string
  items?: Array<{
    sku?: string
    inventoryItemId?: string
    name: string
    qty: number
    unitPrice?: number
    discountGhs?: number
  }>
  totalAmount?: number
  status?: string
  orderedAt?: string
}

function ledgerRowMirrorsOrdersEngine(r: Pick<CustomerIntelLedgerRow, 'remarks'>): boolean {
  return /^Orders Engine\s*·/i.test(String(r.remarks ?? ''))
}

/** Matches GET `/api/dtc/customers` — same field names as the on-page table headers. */
export type CustomerRow = {
  id: string
  customerName: string
  phoneNumber: string
  totalOrders: number
  totalBilled: number
  totalCollected: number
  location: string
  returned: number
  firstOrderDate: string
  lastOrderDate: string
  totalBilledFormatted: string
  totalCollectedFormatted: string
  returnedFormatted: string
  segment: CustomerSegment
  computedSegment: CustomerSegment
}

type SegmentCounts = {
  highLtv: number
  atRisk: number
  new30d: number
  core: number
}

type CustomerSortKey = 'date' | 'amountToCollect' | 'totalCollected' | 'name'

function fmtTableDate(s: string): string {
  if (!s?.trim()) return '—'
  try {
    const d = s.includes('T') ? parseISO(s) : parseISO(`${s}T12:00:00`)
    return Number.isNaN(d.getTime()) ? s : format(d, 'dd MMM yyyy')
  } catch {
    return s
  }
}

function todayLocalYmd(): string {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

type RangePreset = 'all' | '7d' | '1m' | '3m' | '6m' | '12m' | 'custom'

function rangePresetLabel(preset: RangePreset): string {
  switch (preset) {
    case 'all':
      return 'All time'
    case '7d':
      return 'Last 7 days'
    case '1m':
      return 'Last 1 month'
    case '3m':
      return 'Last 3 months'
    case '6m':
      return 'Last 6 months'
    case '12m':
      return 'Last 12 months'
    case 'custom':
      return 'Custom range'
    default:
      return 'All time'
  }
}

function rowIsReturned(row: {
  deliveryStatus?: string
  remarks?: string
  additionalRemarks?: string
}): boolean {
  const hit = (s: string) => {
    const t = s.trim().toLowerCase()
    return t.includes('returned') || t.includes('return')
  }
  return (
    hit(String(row.deliveryStatus ?? '')) ||
    hit(String(row.remarks ?? '')) ||
    hit(String(row.additionalRemarks ?? ''))
  )
}

function orderCollectedGhs(row: CustomerIntelLedgerRow): number {
  // Rows built only from dtc_orders copy the bill into Total Collected. That is not money received.
  if (row.id.startsWith('order:')) return 0
  const total = Number(row.totalCollectedGhs) || 0
  if (total > 0) return total
  return (
    (Number(row.cashCollectedGhs) || 0) +
    (Number(row.momoCollectedGhs) || 0) +
    (Number(row.paystackCollectedGhs) || 0)
  )
}

function unitCostGhs(
  line: { sku?: string; inventoryItemId?: string; name: string },
  byId: Map<string, number>,
  bySku: Map<string, number>,
  byName: Map<string, number>,
): number | null {
  const id = line.inventoryItemId?.trim()
  if (id && byId.has(id)) return byId.get(id) ?? null
  const sku = line.sku?.trim().toUpperCase()
  if (sku && bySku.has(sku)) return bySku.get(sku) ?? null
  const name = line.name.trim().toLowerCase()
  if (name && byName.has(name)) return byName.get(name) ?? null
  return null
}

function OrdersEngineKpiCard({
  label,
  value,
  subtitle,
  icon: Icon,
  iconWrapClass,
  iconClass,
}: {
  label: string
  value: ReactNode
  subtitle: ReactNode
  icon: LucideIcon
  iconWrapClass: string
  iconClass: string
}) {
  return (
    <Card className="dashboard-card p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
          <p className="mt-2 text-2xl font-bold tabular-nums text-foreground">{value}</p>
          <p className="mt-1 text-xs text-muted-foreground">{subtitle}</p>
        </div>
        <div className={cn('shrink-0 rounded-2xl p-3', iconWrapClass)}>
          <Icon className={cn('h-5 w-5', iconClass)} />
        </div>
      </div>
    </Card>
  )
}

type CalendarRange = { fromYmd: string | null; toYmd: string | null }

function isCalendarYmd(v: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(v)
}

/** Calendar day in the browser zone. Ghana is GMT, so this matches the date stored on the order. */
function calendarYmd(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/**
 * Inclusive calendar dates, the same YYYY-MM-DD shown in the Date column.
 * Presets cover whole days, including today, instead of stopping at the current clock time.
 * One custom date means that day only. Two dates are swapped if they are reversed.
 */
function computeRangeYmd(preset: RangePreset, fromInput: string, toInput: string): CalendarRange {
  if (preset === 'all') return { fromYmd: null, toYmd: null }
  if (preset === 'custom') {
    let fromYmd = isCalendarYmd(fromInput) ? fromInput : null
    let toYmd = isCalendarYmd(toInput) ? toInput : null
    if (fromYmd && toYmd && fromYmd > toYmd) {
      const swap = fromYmd
      fromYmd = toYmd
      toYmd = swap
    }
    if (fromYmd && !toYmd) toYmd = fromYmd
    if (toYmd && !fromYmd) fromYmd = toYmd
    return { fromYmd, toYmd }
  }
  const now = new Date()
  const start =
    preset === '7d'
      ? subDays(now, 7)
      : preset === '1m'
        ? subMonths(now, 1)
        : preset === '3m'
          ? subMonths(now, 3)
          : preset === '6m'
            ? subMonths(now, 6)
            : subMonths(now, 12)
  return { fromYmd: calendarYmd(start), toYmd: calendarYmd(now) }
}

function calendarYmdInRange(ymd: string, range: CalendarRange): boolean {
  if (!range.fromYmd && !range.toYmd) return true
  if (!isCalendarYmd(ymd)) return false
  if (range.fromYmd && ymd < range.fromYmd) return false
  if (range.toYmd && ymd > range.toYmd) return false
  return true
}

function describeActiveRange(preset: RangePreset, fromInput: string, toInput: string): string {
  const label = rangePresetLabel(preset)
  const range = computeRangeYmd(preset, fromInput, toInput)
  if (!range.fromYmd || !range.toYmd) return label
  if (range.fromYmd === range.toYmd) return `${label} · ${fmtTableDate(range.fromYmd)}`
  return `${label} · ${fmtTableDate(range.fromYmd)} – ${fmtTableDate(range.toYmd)}`
}

export function CustomerIntelligenceView({
  mode = 'customer-intelligence',
}: {
  mode?: 'orders-engine' | 'customer-intelligence'
} = {}) {
  type DraftItem = DtcOrderLineDraftItem
  const parseItemsOrderedToDraftItems = (s: string): DraftItem[] => {
    const raw = String(s ?? '').trim()
    if (!raw) return [emptyDraftItem()]
    const parts = raw
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean)
    const items = parts.map((p) => {
      const m = p.match(/^(.*?)(?:\s*x\s*(\d+))?$/i)
      const name = String(m?.[1] ?? p).trim()
      const qty = String(m?.[2] ?? '1').trim()
      return {
        pick: INV_PICK_CUSTOM,
        sku: '',
        name,
        qty: qty || '1',
        unitPrice: '',
      } satisfies DraftItem
    })
    return items.length ? items : [emptyDraftItem()]
  }

  const draftItemsToItemsOrdered = (items: DraftItem[]) =>
    items
      .map((it) => {
        const n = it.name.trim()
        if (!n) return ''
        const q = Number.parseInt(it.qty, 10)
        const qty = Number.isFinite(q) && q > 1 ? ` x${q}` : ''
        return `${n}${qty}`
      })
      .filter(Boolean)
      .join(', ')

  const [loading, setLoading] = useState(true)
  const [customers, setCustomers] = useState<CustomerRow[]>([])
  const [ledgerRows, setLedgerRows] = useState<CustomerIntelLedgerRow[]>([])
  const [segments, setSegments] = useState<SegmentCounts | null>(null)
  const [query, setQuery] = useState('')
  const [importing, setImporting] = useState(false)
  const [clearOpen, setClearOpen] = useState(false)
  const [clearPhrase, setClearPhrase] = useState('')
  const [clearing, setClearing] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [editingRow, setEditingRow] = useState(false)
  const [editRow, setEditRow] = useState<CustomerIntelLedgerRow | null>(null)
  const [editForm, setEditForm] = useState({
    date: '',
    orderNumber: '',
    itemsOrdered: '',
    customerName: '',
    phoneNumber: '',
    location: '',
    riderAssigned: '',
    amountToCollectGhs: '',
    cashCollectedGhs: '',
    momoCollectedGhs: '',
    paystackCollectedGhs: '',
    totalCollectedGhs: '',
    paymentMethod: '',
    deliveryStatus: '',
    remarks: '',
    additionalRemarks: '',
    items: [emptyDraftItem()],
  })
  const [createOpen, setCreateOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [newOrderOpen, setNewOrderOpen] = useState(false)
  const [newOrderSubmitting, setNewOrderSubmitting] = useState(false)
  const [sortBy, setSortBy] = useState<CustomerSortKey>('date')
  const [rangePreset, setRangePreset] = useState<RangePreset>('all')
  const [rangeFrom, setRangeFrom] = useState('')
  const [rangeTo, setRangeTo] = useState('')
  const [createForm, setCreateForm] = useState({
    date: '',
    orderNumber: '',
    itemsOrdered: '',
    customerName: '',
    phoneNumber: '',
    location: '',
    riderAssigned: '',
    amountToCollectGhs: '',
    cashCollectedGhs: '',
    momoCollectedGhs: '',
    paystackCollectedGhs: '',
    totalCollectedGhs: '',
    paymentMethod: '',
    deliveryStatus: '',
    remarks: '',
    additionalRemarks: '',
  })

  const [newOrderForm, setNewOrderForm] = useState({
    date: todayLocalYmd(),
    orderNumber: '',
    itemsOrdered: '',
    customerName: '',
    phoneNumber: '',
    location: '',
    riderAssigned: '',
    amountToCollectGhs: '',
    cashCollectedGhs: '',
    momoCollectedGhs: '',
    paystackCollectedGhs: '',
    totalCollectedGhs: '',
    paymentMethod: '',
    deliveryStatus: DELIVERY_STATUS_NONE,
    remarks: '',
    additionalRemarks: '',
    items: [emptyDraftItem()],
  })

  const [inventoryPickerRows, setInventoryPickerRows] = useState<DtcInventoryPickerRow[]>([])

  function customerSearchToFormFields(hit: DtcOrderCustomerSearchHit) {
    return {
      customerName: hit.customerName,
      phoneNumber: hit.phoneNumber,
      location: hit.location,
    }
  }

  async function submitNewOrder(e: React.FormEvent) {
    e.preventDefault()
    const name = newOrderForm.customerName.trim()
    if (!name) {
      toast.error('Enter a customer name')
      return
    }
    if (newOrderForm.items.some((it) => draftLineDiscountInvalid(it))) {
      toast.error('Enter a valid discount on each line')
      return
    }
    const itemsPayload = newOrderForm.items.flatMap((it) => {
      const money = draftLineMoney(it)
      if (!money || money.unitPrice <= 0 || !it.name.trim()) return []
      const invId = inventoryItemIdForOrderPayload(it)
      return [
        {
          ...(it.sku.trim() ? { sku: it.sku.trim() } : {}),
          ...(invId ? { inventoryItemId: invId } : {}),
          name: it.name.trim(),
          qty: money.qty,
          unitPrice: money.unitPrice,
          ...(money.discount > 0 ? { discountGhs: money.discount } : {}),
        },
      ]
    })

    if (itemsPayload.length === 0) {
      toast.error('Add at least one line item with quantity and a unit price greater than 0')
      return
    }

    const computedItemsOrdered = newOrderForm.items
      .map((it) => {
        const n = it.name.trim()
        if (!n) return ''
        const q = Number.parseInt(it.qty, 10)
        const qty = Number.isFinite(q) && q > 1 ? ` x${q}` : ''
        return `${n}${qty}`
      })
      .filter(Boolean)
      .join(', ')

    const computedSubtotal = itemsPayload.reduce((sum, it) => sum + it.qty * it.unitPrice, 0)
    const discountGhs = itemsPayload.reduce((sum, it) => sum + (it.discountGhs ?? 0), 0)
    const computedTotal = Math.max(0, computedSubtotal - discountGhs)

    const dateYmd = newOrderForm.date.trim()
    const orderedAt =
      dateYmd && /^\d{4}-\d{2}-\d{2}$/.test(dateYmd)
        ? new Date(`${dateYmd}T12:00:00.000Z`).toISOString()
        : undefined

    setNewOrderSubmitting(true)
    try {
      const res = await fetch('/api/dtc/orders', {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customer: name,
          customerPhone: newOrderForm.phoneNumber.trim() || undefined,
          customerLocation: newOrderForm.location.trim() || undefined,
          channel: 'Other',
          orderedAt,
          paymentMethod: mapCiPaymentLabelToDtcOrderPaymentMethod(newOrderForm.paymentMethod),
          items: itemsPayload,
          ...(discountGhs > 0 ? { discountGhs } : {}),
          status: 'processing',
        }),
      })
      if (res.status === 401) {
        toast.error('Session expired')
        return
      }
      const data = (await res.json().catch(() => ({}))) as {
        error?: string
        customerIntelligenceRow?: { id: string }
      }
      if (!res.ok) throw new Error(data.error ?? 'Could not add order')

      const ledgerId = data.customerIntelligenceRow?.id
      if (ledgerId) {
        const amountToCollectGhs =
          newOrderForm.amountToCollectGhs.trim() === ''
            ? computedTotal
            : Number(newOrderForm.amountToCollectGhs)
        const patchBody: Record<string, unknown> = {
          itemsOrdered: computedItemsOrdered || undefined,
          amountToCollectGhs: Number.isFinite(amountToCollectGhs) ? amountToCollectGhs : computedTotal,
          cashCollectedGhs:
            newOrderForm.cashCollectedGhs.trim() === '' ? 0 : Number(newOrderForm.cashCollectedGhs),
          momoCollectedGhs:
            newOrderForm.momoCollectedGhs.trim() === '' ? 0 : Number(newOrderForm.momoCollectedGhs),
          paystackCollectedGhs:
            newOrderForm.paystackCollectedGhs.trim() === '' ? 0 : Number(newOrderForm.paystackCollectedGhs),
          totalCollectedGhs:
            newOrderForm.totalCollectedGhs.trim() === '' ? 0 : Number(newOrderForm.totalCollectedGhs),
        }
        if (newOrderForm.riderAssigned.trim()) {
          patchBody.riderAssigned = newOrderForm.riderAssigned.trim()
        }
        if (
          newOrderForm.deliveryStatus.trim() &&
          newOrderForm.deliveryStatus !== DELIVERY_STATUS_NONE
        ) {
          patchBody.deliveryStatus = newOrderForm.deliveryStatus.trim()
        }
        if (newOrderForm.paymentMethod.trim()) {
          patchBody.paymentMethod = newOrderForm.paymentMethod.trim()
        }
        if (newOrderForm.remarks.trim()) {
          patchBody.remarks = newOrderForm.remarks.trim()
        }
        if (newOrderForm.additionalRemarks.trim()) {
          patchBody.additionalRemarks = newOrderForm.additionalRemarks.trim()
        }

        try {
          const patchRes = await fetch(`/api/dtc/customer-intelligence/${ledgerId}`, {
            method: 'PATCH',
            credentials: 'include',
            cache: 'no-store',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(patchBody),
          })
          if (!patchRes.ok) {
            const err = (await patchRes.json().catch(() => ({}))) as { error?: string }
            console.warn('[submitNewOrder] ledger PATCH', err.error ?? patchRes.status)
          }
        } catch {
          // best-effort — order + mirror already saved
        }
      }

      toast.success('Order added')
      setNewOrderOpen(false)
      setNewOrderForm({
        date: todayLocalYmd(),
        orderNumber: '',
        itemsOrdered: '',
        customerName: '',
        phoneNumber: '',
        location: '',
        riderAssigned: '',
        amountToCollectGhs: '',
        cashCollectedGhs: '',
        momoCollectedGhs: '',
        paystackCollectedGhs: '',
        totalCollectedGhs: '',
        paymentMethod: '',
        deliveryStatus: DELIVERY_STATUS_NONE,
        remarks: '',
        additionalRemarks: '',
        items: [emptyDraftItem()],
      })
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to add order')
    } finally {
      setNewOrderSubmitting(false)
    }
  }

  async function load() {
    setLoading(true)
    try {
      const [ledgerRes, customersRes, ordersRes, invRes] = await Promise.all([
        fetch('/api/dtc/customer-intelligence', { credentials: 'include', cache: 'no-store' }),
        fetch('/api/dtc/customers', { credentials: 'include', cache: 'no-store' }),
        // Include legacy Orders Engine orders (saved in dtc_orders) so searches match what you see elsewhere.
        mode === 'orders-engine'
          ? fetch('/api/dtc/orders', { credentials: 'include', cache: 'no-store' })
          : Promise.resolve(null as any),
        fetch('/api/dtc/inventory', { credentials: 'include', cache: 'no-store' }),
      ])
      if (ledgerRes.status === 401 || customersRes.status === 401 || ordersRes?.status === 401) {
        toast.error('Session expired. Sign in again.')
        return
      }
      if (!ledgerRes.ok || !customersRes.ok) throw new Error('Failed to load customer intelligence')

      if (invRes.ok) {
        try {
          const invJson = (await invRes.json()) as { items?: unknown[] }
          const raw = Array.isArray(invJson.items) ? invJson.items : []
          setInventoryPickerRows(normalizeDtcInventoryPickerRows(raw))
        } catch {
          setInventoryPickerRows([])
        }
      } else {
        setInventoryPickerRows([])
      }

      const ledgerJson = (await ledgerRes.json()) as { rows: CustomerIntelLedgerRow[] }
      const customersJson = (await customersRes.json()) as {
        customers: CustomerRow[]
        segments: SegmentCounts
      }
      const baseRows = Array.isArray(ledgerJson.rows) ? ledgerJson.rows : []

      // Merge in /api/dtc/orders (created earlier when this page was the Orders Engine).
      // These are shown as additional rows (deduped by orderNumber).
      let merged = baseRows
      if (mode === 'orders-engine' && ordersRes && ordersRes.ok) {
        try {
          const ordersJson = (await ordersRes.json()) as { orders?: OrdersEngineOrderRow[] }
          const orders = Array.isArray(ordersJson.orders) ? ordersJson.orders : []
          const orderByNumber = new Map<string, OrdersEngineOrderRow>()
          for (const o of orders) {
            const k = (o.orderNumber ?? '').trim()
            if (k) orderByNumber.set(k, o)
          }

          const toItemsOrdered = (items: OrdersEngineOrderRow['items']) =>
            (items ?? [])
              .map((it) => {
                const n = String(it?.name ?? '').trim()
                const q = Number(it?.qty ?? 0)
                if (!n) return ''
                return q > 1 ? `${n} x${q}` : n
              })
              .filter(Boolean)
              .join(', ')

          const enrichedBase: CustomerIntelLedgerRow[] = baseRows.map((r) => {
            const on = (r.orderNumber ?? '').trim()
            if (!on || !ledgerRowMirrorsOrdersEngine(r)) return r
            const orderRow = orderByNumber.get(on)
            const id = orderRow?.id?.trim()
            if (!id || !/^[a-f\d]{24}$/i.test(id) || !orderRow) return r
            const orderItems = orderRow.items?.length
              ? orderRow.items.map((it) => {
                  const inv = String((it as { inventoryItemId?: string }).inventoryItemId ?? '').trim()
                  return {
                    ...(it.sku ? { sku: String(it.sku) } : {}),
                    ...(inv && /^[a-f\d]{24}$/i.test(inv) ? { inventoryItemId: inv } : {}),
                    name: String(it.name ?? ''),
                    qty: Number(it.qty ?? 0) || 0,
                    unitPrice: Number((it as { unitPrice?: number }).unitPrice ?? 0) || 0,
                    ...(() => {
                      const qty = Number(it.qty ?? 0) || 0
                      const unitPrice = Number((it as { unitPrice?: number }).unitPrice ?? 0) || 0
                      const raw = Number((it as { discountGhs?: number }).discountGhs)
                      const gross = qty * unitPrice
                      if (!Number.isFinite(raw) || raw <= 0 || gross <= 0) return {}
                      return { discountGhs: Math.min(gross, raw) }
                    })(),
                  }
                })
              : undefined
            return {
              ...r,
              engineMongoOrderId: id,
              ...(orderItems
                ? { items: orderItems, itemsOrdered: toItemsOrdered(orderRow.items) }
                : {}),
            }
          })

          const fromOrders: CustomerIntelLedgerRow[] = orders.map((o) => ({
            id: `order:${o.id}`,
            orderedAt: o.orderedAt ?? null,
            createdAt: o.orderedAt ?? '',
            updatedAt: o.orderedAt ?? '',
            orderNumber: o.orderNumber ?? '',
            itemsOrdered: toItemsOrdered(o.items),
            items: (o.items ?? []).map((it) => {
              const inv = String((it as { inventoryItemId?: string }).inventoryItemId ?? '').trim()
              return {
                ...(it.sku ? { sku: String(it.sku) } : {}),
                ...(inv && /^[a-f\d]{24}$/i.test(inv) ? { inventoryItemId: inv } : {}),
                name: String(it.name ?? ''),
                qty: Number(it.qty ?? 0) || 0,
                unitPrice: Number((it as { unitPrice?: number }).unitPrice ?? 0) || 0,
                ...(() => {
                  const qty = Number(it.qty ?? 0) || 0
                  const unitPrice = Number((it as { unitPrice?: number }).unitPrice ?? 0) || 0
                  const raw = Number((it as { discountGhs?: number }).discountGhs)
                  const gross = qty * unitPrice
                  if (!Number.isFinite(raw) || raw <= 0 || gross <= 0) return {}
                  return { discountGhs: Math.min(gross, raw) }
                })(),
              }
            }),
            customerName: o.customer ?? '',
            phoneNumber: String(o.customerPhone ?? ''),
            location: String(o.customerLocation ?? ''),
            riderAssigned: '',
            amountToCollectGhs: Number(o.totalAmount ?? 0) || 0,
            cashCollectedGhs: 0,
            momoCollectedGhs: 0,
            paystackCollectedGhs: 0,
            totalCollectedGhs: Number(o.totalAmount ?? 0) || 0,
            paymentMethod: String(o.paymentMethod ?? ''),
            deliveryStatus: String(o.status ?? ''),
            remarks: '',
            additionalRemarks: '',
          }))

          const seen = new Set(enrichedBase.map((r) => (r.orderNumber ?? '').trim()).filter(Boolean))
          const add = fromOrders.filter((r) => {
            const k = (r.orderNumber ?? '').trim()
            if (!k) return true
            if (seen.has(k)) return false
            seen.add(k)
            return true
          })
          merged = [...enrichedBase, ...add]
        } catch {
          merged = baseRows
        }
      }

      setLedgerRows(merged)
      setCustomers(customersJson.customers)
      setSegments(customersJson.segments)
    } catch {
      toast.error('Could not load customers')
      setInventoryPickerRows([])
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  useEffect(() => {
    if (!newOrderOpen && !editOpen) return
    let cancelled = false
    void (async () => {
      try {
        const res = await fetch('/api/dtc/inventory', { credentials: 'include', cache: 'no-store' })
        if (cancelled || !res.ok) return
        const invJson = (await res.json()) as { items?: unknown[] }
        const raw = Array.isArray(invJson.items) ? invJson.items : []
        if (!cancelled) setInventoryPickerRows(normalizeDtcInventoryPickerRows(raw))
      } catch {
        if (!cancelled) setInventoryPickerRows([])
      }
    })()
    return () => {
      cancelled = true
    }
  }, [newOrderOpen, editOpen])

  const displayRows = useMemo(() => {
    const q = query.trim().toLowerCase()
    const range = computeRangeYmd(rangePreset, rangeFrom, rangeTo)
    const base = ledgerRows.filter((r) => {
      const okSearch = !q
        ? true
        : [
            r.customerName,
            r.phoneNumber,
            r.location,
            r.riderAssigned,
            r.orderNumber,
            r.paymentMethod,
            r.deliveryStatus,
            r.remarks,
            r.additionalRemarks,
          ]
            .join(' ')
            .toLowerCase()
            .includes(q)
      if (!okSearch) return false
      return calendarYmdInRange(ledgerRowDateYmd(r), range)
    })

    base.sort((a, b) => {
      switch (sortBy) {
        case 'name':
          return a.customerName.localeCompare(b.customerName)
        case 'amountToCollect':
          return (b.amountToCollectGhs ?? 0) - (a.amountToCollectGhs ?? 0)
        case 'totalCollected':
          return (b.totalCollectedGhs ?? 0) - (a.totalCollectedGhs ?? 0)
        case 'date':
        default: {
          const ta = ledgerRowUtcMs(a)
          const tb = ledgerRowUtcMs(b)
          return tb - ta
        }
      }
    })

    return base
  }, [ledgerRows, query, rangeFrom, rangePreset, rangeTo, sortBy])

  const totals = useMemo(() => {
    const normalizePhone = (p: string) => p.replace(/[^\d+]/g, '').trim()
    const uniqueCustomerKeys = new Set(
      ledgerRows.map((r) => {
        const p = normalizePhone(r.phoneNumber ?? '')
        // Unique identifier is phone number; if missing, fall back to name so blanks don't collapse.
        return p ? `p:${p}` : `n:${String(r.customerName ?? '').trim().toLowerCase()}`
      }),
    )
    const totalCustomers = uniqueCustomerKeys.size
    const totalOrders = customers.reduce((sum, c) => sum + (Number.isFinite(c.totalOrders) ? c.totalOrders : 0), 0)
    const totalBilled = customers.reduce((sum, c) => sum + c.totalBilled, 0)
    const avgTotalBilled = totalCustomers === 0 ? 0 : totalBilled / totalCustomers
    return { totalCustomers, totalOrders, totalBilled, avgTotalBilled }
  }, [customers, ledgerRows])

  const displayCustomers = useMemo(() => {
    const q = query.trim().toLowerCase()
    const range = computeRangeYmd(rangePreset, rangeFrom, rangeTo)

    const ymdToMs = (ymd: string) => {
      const v = String(ymd ?? '').trim()
      if (!v) return NaN
      const d = new Date(`${v}T12:00:00.000Z`)
      return Number.isNaN(d.getTime()) ? NaN : d.getTime()
    }

    const base = customers.filter((c) => {
      const okSearch = !q
        ? true
        : [
            c.customerName,
            c.phoneNumber,
            c.location,
            c.segment,
            c.computedSegment,
          ]
            .join(' ')
            .toLowerCase()
            .includes(q)
      if (!okSearch) return false
      return calendarYmdInRange(String(c.lastOrderDate ?? '').slice(0, 10), range)
    })

    base.sort((a, b) => {
      switch (sortBy) {
        case 'name':
          return a.customerName.localeCompare(b.customerName)
        case 'amountToCollect':
          return (b.totalBilled ?? 0) - (a.totalBilled ?? 0)
        case 'totalCollected':
          return (b.totalCollected ?? 0) - (a.totalCollected ?? 0)
        case 'date':
        default: {
          const ta = ymdToMs(a.lastOrderDate)
          const tb = ymdToMs(b.lastOrderDate)
          return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0)
        }
      }
    })

    return base
  }, [customers, query, rangeFrom, rangePreset, rangeTo, sortBy])

  const customerIntelCards = useMemo(() => {
    const now = new Date()
    const ymdToMs = (ymd: string) => {
      const v = String(ymd ?? '').trim()
      if (!v) return NaN
      const d = new Date(`${v}T12:00:00.000Z`)
      return Number.isNaN(d.getTime()) ? NaN : d.getTime()
    }

    let totalBilled = 0
    let highBilled = 0
    let atRisk = 0

    for (const c of displayCustomers) {
      const billed = Number(c.totalBilled ?? 0) || 0
      totalBilled += billed
      const orders = Number(c.totalOrders ?? 0) || 0
      if (billed >= 2000 || orders >= 10) highBilled += 1

      const lastMs = ymdToMs(c.lastOrderDate)
      if (Number.isFinite(lastMs)) {
        const daysSince = Math.floor((now.getTime() - lastMs) / 86_400_000)
        if (daysSince >= 60) atRisk += 1
      }
    }

    const avgTotalBilled =
      displayCustomers.length === 0 ? 0 : totalBilled / displayCustomers.length
    const atRiskPct =
      displayCustomers.length === 0 ? 0 : (atRisk / displayCustomers.length) * 100
    return { avgTotalBilled, highBilled, atRisk, atRiskPct }
  }, [displayCustomers])

  const ordersEngineCards = useMemo(() => {
    const range = computeRangeYmd(rangePreset, rangeFrom, rangeTo)
    const rowsForCards =
      mode !== 'orders-engine' || (!range.fromYmd && !range.toYmd)
        ? ledgerRows
        : ledgerRows.filter((r) => calendarYmdInRange(ledgerRowDateYmd(r), range))

    const normalizePhone = (p: string) => p.replace(/[^\d+]/g, '').trim()
    const uniqueCustomerKeys = new Set(
      rowsForCards.map((r) => {
        const p = normalizePhone(r.phoneNumber ?? '')
        return p ? `p:${p}` : `n:${String(r.customerName ?? '').trim().toLowerCase()}`
      }),
    )
    const totalOrders = rowsForCards.length
    const activeRows = rowsForCards.filter((r) => !rowIsReturned(r))
    const recordedCollectedGhs = (r: (typeof rowsForCards)[number]) =>
      r.id.startsWith('order:') ? 0 : Number(r.totalCollectedGhs) || 0
    const totalBilled = activeRows.reduce((s, r) => s + (Number(r.amountToCollectGhs ?? 0) || 0), 0)
    const totalCollected = rowsForCards.reduce((s, r) => s + recordedCollectedGhs(r), 0)
    const totalEarnings = activeRows.reduce((s, r) => s + recordedCollectedGhs(r), 0)
    const returnedCount = rowsForCards.length - activeRows.length
    const outstandingGhs = Math.max(0, totalBilled - totalEarnings)
    const collectionRatePct = totalBilled > 0 ? (totalEarnings / totalBilled) * 100 : null

    const costById = new Map<string, number>()
    const costBySku = new Map<string, number>()
    const costByName = new Map<string, number>()
    for (const item of inventoryPickerRows) {
      if (item.costGhs == null) continue
      costById.set(item.id, item.costGhs)
      costBySku.set(item.sku.trim().toUpperCase(), item.costGhs)
      costByName.set(item.name.trim().toLowerCase(), item.costGhs)
    }
    let profitGhs = 0
    let ordersWithoutProducts = 0
    let uncostedLines = 0
    for (const row of rowsForCards) {
      if (rowIsReturned(row)) continue
      const collected = orderCollectedGhs(row)
      // No money received: do not subtract product cost. That was pulling profit down.
      if (collected <= 0) continue
      const lines = row.items ?? []
      if (lines.length === 0) {
        ordersWithoutProducts += 1
        continue
      }
      let revenue = 0
      let knownRevenue = 0
      let knownQty = 0
      let totalQty = 0
      let knownCost = 0
      for (const line of lines) {
        const qty = Number(line.qty) || 0
        if (qty <= 0) continue
        const gross = qty * (Number(line.unitPrice) || 0)
        const rawDiscount = Number(line.discountGhs) || 0
        const lineDiscount = rawDiscount > 0 ? Math.min(gross, rawDiscount) : 0
        const lineRevenue = Math.max(0, gross - lineDiscount)
        revenue += lineRevenue
        totalQty += qty
        const cost = unitCostGhs(line, costById, costBySku, costByName)
        if (cost == null) {
          uncostedLines += 1
          continue
        }
        knownRevenue += lineRevenue
        knownQty += qty
        knownCost += qty * cost
      }
      if (knownQty === 0) continue
      const share =
        revenue > 0 ? knownRevenue / revenue : totalQty > 0 ? knownQty / totalQty : 1
      profitGhs += collected * share - knownCost
    }

    return {
      uniqueCustomers: uniqueCustomerKeys.size,
      totalOrders,
      totalBilled,
      totalCollected,
      totalEarnings,
      returnedCount,
      outstandingGhs,
      collectionRatePct,
      profitGhs,
      ordersWithoutProducts,
      uncostedLines,
    }
  }, [inventoryPickerRows, ledgerRows, mode, rangeFrom, rangePreset, rangeTo])

  function handleExport() {
    const exportRows = mode === 'orders-engine' ? displayRows : ledgerRows
    if (exportRows.length === 0) {
      toast.message('No rows to export yet')
      return
    }
    const header = [
      '#',
      'Date',
      'Order #',
      'Customer Name',
      'Phone Number',
      'Location',
      'Rider Assigned',
      'Amount to Collect (GHC)',
      'Cash Collected (GHC)',
      'MoMo Collected (GHC)',
      'Paystack Collected (GHC)',
      'Total Collected (GHC)',
      'Payment Method',
      'Delivery Status',
      'Remarks',
      'Additional Remarks',
    ]
    const lines = [
      header.join(','),
      ...exportRows.map((r, i) =>
        [
          i + 1,
          ledgerRowDateYmd(r),
          `"${(r.orderNumber ?? '').replace(/"/g, '""')}"`,
          `"${(r.customerName ?? '').replace(/"/g, '""')}"`,
          `"${(r.phoneNumber ?? '').replace(/"/g, '""')}"`,
          `"${(r.location ?? '').replace(/"/g, '""')}"`,
          `"${(r.riderAssigned ?? '').replace(/"/g, '""')}"`,
          r.amountToCollectGhs,
          r.cashCollectedGhs,
          r.momoCollectedGhs,
          r.paystackCollectedGhs,
          r.totalCollectedGhs,
          `"${(r.paymentMethod ?? '').replace(/"/g, '""')}"`,
          `"${(r.deliveryStatus ?? '').replace(/"/g, '""')}"`,
          `"${(r.remarks ?? '').replace(/"/g, '""')}"`,
          `"${(r.additionalRemarks ?? '').replace(/"/g, '""')}"`,
        ].join(','),
      ),
    ]
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `dtc-customer-intelligence-ledger-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(url)
    toast.success('Download started')
  }

  function handleExportExcel() {
    const exportRows = mode === 'orders-engine' ? displayRows : ledgerRows
    if (exportRows.length === 0) {
      toast.message('No rows to export yet')
      return
    }

    const wb = XLSX.utils.book_new()

    const sheet = XLSX.utils.json_to_sheet(
      exportRows.map((r, i) => ({
        '#': i + 1,
        Date: ledgerRowDateYmd(r),
        'Order #': r.orderNumber,
        'Customer Name': r.customerName,
        'Phone Number': r.phoneNumber,
        Location: r.location,
        'Rider Assigned': r.riderAssigned,
        'Amount to Collect (GHC)': r.amountToCollectGhs,
        'Cash Collected (GHC)': r.cashCollectedGhs,
        'MoMo Collected (GHC)': r.momoCollectedGhs,
        'Paystack Collected (GHC)': r.paystackCollectedGhs,
        'Total Collected (GHC)': r.totalCollectedGhs,
        'Payment Method': r.paymentMethod,
        'Delivery Status': r.deliveryStatus,
        Remarks: r.remarks,
        'Additional Remarks': r.additionalRemarks,
      })),
    )
    XLSX.utils.book_append_sheet(wb, sheet, 'Customer Intelligence')

    const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' })
    const blob = new Blob([out], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `dtc-customer-intelligence-ledger-${new Date().toISOString().slice(0, 10)}.xlsx`
    a.click()
    URL.revokeObjectURL(url)
    toast.success('Excel download started')
  }

  async function handleImportExcel(file: File) {
    setImporting(true)
    try {
      const fd = new FormData()
      fd.set('file', file)
      const res = await fetch('/api/dtc/customer-intelligence/import-file', {
        method: 'POST',
        credentials: 'include',
        body: fd,
      })
      if (res.status === 401) {
        toast.error('Session expired. Sign in again.')
        return
      }
      const data = (await res.json().catch(() => ({}))) as {
        error?: string
        ledgerRowCount?: number
      }
      if (!res.ok) {
        throw new Error(data.error ?? 'Import failed')
      }
      toast.success(`Imported ${Number(data.ledgerRowCount ?? 0).toLocaleString()} rows`)
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Import failed')
    } finally {
      setImporting(false)
    }
  }

  async function handleResetCustomers() {
    const phrase = clearPhrase.trim()
    if (phrase !== CLEAR_DTC_CUSTOMERS_CONFIRM) {
      toast.error(`Type ${CLEAR_DTC_CUSTOMERS_CONFIRM} to confirm`)
      return
    }
    setClearing(true)
    try {
      const res = await fetch('/api/dtc/customer-intelligence/reset', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: CLEAR_DTC_CUSTOMERS_CONFIRM }),
      })
      if (res.status === 401) {
        toast.error('Session expired. Sign in again.')
        return
      }
      const data = (await res.json().catch(() => ({}))) as {
        error?: string
        deletedLedgerRows?: number
      }
      if (!res.ok) {
        throw new Error(data.error ?? 'Could not clear customers')
      }
      toast.success(`Cleared ${Number(data.deletedLedgerRows ?? 0).toLocaleString()} rows`)
      setClearOpen(false)
      setClearPhrase('')
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not clear customers')
    } finally {
      setClearing(false)
    }
  }

  async function handleCreateCustomer(e: React.FormEvent) {
    e.preventDefault()
    const name = createForm.customerName.trim()
    if (!name) {
      toast.error('Enter a customer name')
      return
    }

    setCreating(true)
    try {
      const res = await fetch('/api/dtc/customer-intelligence', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          date: createForm.date.trim() || undefined,
          orderNumber: createForm.orderNumber.trim() || undefined,
          itemsOrdered: createForm.itemsOrdered.trim() || undefined,
          customerName: name,
          phoneNumber: createForm.phoneNumber.trim() || undefined,
          location: createForm.location.trim() || undefined,
          riderAssigned: createForm.riderAssigned.trim() || undefined,
          amountToCollectGhs: createForm.amountToCollectGhs.trim() === '' ? 0 : Number(createForm.amountToCollectGhs),
          cashCollectedGhs: createForm.cashCollectedGhs.trim() === '' ? 0 : Number(createForm.cashCollectedGhs),
          momoCollectedGhs: createForm.momoCollectedGhs.trim() === '' ? 0 : Number(createForm.momoCollectedGhs),
          paystackCollectedGhs: createForm.paystackCollectedGhs.trim() === '' ? 0 : Number(createForm.paystackCollectedGhs),
          totalCollectedGhs: createForm.totalCollectedGhs.trim() === '' ? 0 : Number(createForm.totalCollectedGhs),
          paymentMethod: createForm.paymentMethod.trim() || undefined,
          deliveryStatus: createForm.deliveryStatus.trim() || undefined,
          remarks: createForm.remarks.trim() || undefined,
          additionalRemarks: createForm.additionalRemarks.trim() || undefined,
        }),
      })
      if (res.status === 401) {
        toast.error('Session expired. Sign in again.')
        return
      }
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) throw new Error(data.error ?? 'Could not add row')
      toast.success('Row added')
      setCreateOpen(false)
      setCreateForm({
        date: '',
        orderNumber: '',
        itemsOrdered: '',
        customerName: '',
        phoneNumber: '',
        location: '',
        riderAssigned: '',
        amountToCollectGhs: '',
        cashCollectedGhs: '',
        momoCollectedGhs: '',
        paystackCollectedGhs: '',
        totalCollectedGhs: '',
        paymentMethod: '',
        deliveryStatus: '',
        remarks: '',
        additionalRemarks: '',
      })
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to add row')
    } finally {
      setCreating(false)
    }
  }

  function openEditRow(r: CustomerIntelLedgerRow) {
    setEditRow(r)
    setEditForm({
      date: ledgerRowDateYmd(r),
      orderNumber: r.orderNumber ?? '',
      itemsOrdered: r.itemsOrdered ?? '',
      customerName: r.customerName ?? '',
      phoneNumber: r.phoneNumber ?? '',
      location: r.location ?? '',
      riderAssigned: r.riderAssigned ?? '',
      amountToCollectGhs: String(r.amountToCollectGhs ?? 0),
      cashCollectedGhs: String(r.cashCollectedGhs ?? 0),
      momoCollectedGhs: String(r.momoCollectedGhs ?? 0),
      paystackCollectedGhs: String(r.paystackCollectedGhs ?? 0),
      totalCollectedGhs: String(r.totalCollectedGhs ?? 0),
      paymentMethod: r.paymentMethod ?? '',
      deliveryStatus: deliveryStatusToSelectValue(r.deliveryStatus ?? ''),
      remarks: r.remarks ?? '',
      additionalRemarks: r.additionalRemarks ?? '',
      items:
        r.items && Array.isArray(r.items) && r.items.length
          ? r.items.map((it) => {
              const idFromOrder = String((it as { inventoryItemId?: string }).inventoryItemId ?? '').trim()
              const pickFromStored =
                idFromOrder && /^[a-f\d]{24}$/i.test(idFromOrder) ? idFromOrder : undefined
              const skuUp = String(it.sku ?? '').trim().toUpperCase()
              const invRow = skuUp
                ? inventoryPickerRows.find((row) => row.sku.toUpperCase() === skuUp)
                : undefined
              return {
                pick: pickFromStored ?? invRow?.id ?? INV_PICK_CUSTOM,
                sku: String(it.sku ?? ''),
                name: String(it.name ?? ''),
                qty: String(it.qty ?? 1),
                unitPrice: String(it.unitPrice ?? ''),
                discountGhs:
                  Number((it as { discountGhs?: number }).discountGhs) > 0
                    ? String((it as { discountGhs?: number }).discountGhs)
                    : '',
                ...(idFromOrder && /^[a-f\d]{24}$/i.test(idFromOrder)
                  ? { inventoryItemId: idFromOrder }
                  : {}),
              }
            })
          : parseItemsOrderedToDraftItems(r.itemsOrdered ?? ''),
    })
    setEditOpen(true)
  }

  async function submitEditRow(e: React.FormEvent) {
    e.preventDefault()
    if (!editRow) return
    const name = editForm.customerName.trim()
    if (!name) {
      toast.error('Enter a customer name')
      return
    }
    if (editForm.items.some((it) => draftLineDiscountInvalid(it))) {
      toast.error('Enter a valid discount on each line')
      return
    }
    setEditingRow(true)
    try {
      const computedItemsOrdered = draftItemsToItemsOrdered(editForm.items)
      const items = editForm.items.flatMap((it) => {
        const money = draftLineMoney(it)
        if (!money || !it.name.trim()) return []
        const invId = inventoryItemIdForOrderPayload(it)
        return [
          {
            ...(it.sku.trim() ? { sku: it.sku.trim() } : {}),
            ...(invId ? { inventoryItemId: invId } : {}),
            name: it.name.trim(),
            qty: money.qty,
            unitPrice: money.unitPrice,
            ...(money.discount > 0 ? { discountGhs: money.discount } : {}),
          },
        ]
      })

      const isLegacyOrder = editRow.id.startsWith('order:')
      const legacyId = isLegacyOrder ? editRow.id.slice('order:'.length) : ''
      const engineMongoId = (editRow.engineMongoOrderId ?? '').trim()
      const orderPatchId =
        /^[a-f\d]{24}$/i.test(legacyId) ? legacyId : /^[a-f\d]{24}$/i.test(engineMongoId) ? engineMongoId : ''

      const hasStructuredItems = items.length > 0
      const itemsOrderedPayload = hasStructuredItems
        ? computedItemsOrdered || undefined
        : editForm.itemsOrdered.trim() || computedItemsOrdered || undefined

      const orderPatchBody: Record<string, unknown> = {
        customer: name,
        customerPhone: editForm.phoneNumber.trim() || undefined,
        customerLocation: editForm.location.trim() || undefined,
        paymentMethod: editForm.paymentMethod.trim()
          ? mapCiPaymentLabelToDtcOrderPaymentMethod(editForm.paymentMethod)
          : undefined,
        orderedAt: editForm.date.trim()
          ? new Date(`${editForm.date.trim()}T12:00:00.000Z`).toISOString()
          : undefined,
      }
      const mappedOrderStatus = mapDeliveryLabelToOrderStatus(editForm.deliveryStatus)
      if (mappedOrderStatus) {
        orderPatchBody.status = mappedOrderStatus
      }
      if (hasStructuredItems) {
        orderPatchBody.items = items
        orderPatchBody.discountGhs = items.reduce((sum, it) => sum + (it.discountGhs ?? 0), 0)
      }

      const ledgerPatchBody: Record<string, unknown> = {
        date: editForm.date.trim() || undefined,
        orderNumber: editForm.orderNumber.trim() || undefined,
        itemsOrdered: itemsOrderedPayload,
        customerName: name,
        phoneNumber: editForm.phoneNumber.trim() || undefined,
        location: editForm.location.trim() || undefined,
        riderAssigned: editForm.riderAssigned.trim() || undefined,
        amountToCollectGhs:
          editForm.amountToCollectGhs.trim() === '' ? undefined : Number(editForm.amountToCollectGhs),
        cashCollectedGhs:
          editForm.cashCollectedGhs.trim() === '' ? undefined : Number(editForm.cashCollectedGhs),
        momoCollectedGhs:
          editForm.momoCollectedGhs.trim() === '' ? undefined : Number(editForm.momoCollectedGhs),
        paystackCollectedGhs:
          editForm.paystackCollectedGhs.trim() === '' ? undefined : Number(editForm.paystackCollectedGhs),
        totalCollectedGhs:
          editForm.totalCollectedGhs.trim() === '' ? undefined : Number(editForm.totalCollectedGhs),
        paymentMethod: editForm.paymentMethod.trim() || undefined,
        deliveryStatus:
          editForm.deliveryStatus.trim() && editForm.deliveryStatus !== DELIVERY_STATUS_NONE
            ? editForm.deliveryStatus.trim()
            : undefined,
        remarks: editForm.remarks.trim() || undefined,
        additionalRemarks: editForm.additionalRemarks.trim() || undefined,
      }
      if (hasStructuredItems) {
        ledgerPatchBody.items = items
      }

      const ledgerPatchId =
        !editRow.id.startsWith('order:') && /^[a-f\d]{24}$/i.test(editRow.id) ? editRow.id : ''

      let res: Response
      if (orderPatchId) {
        res = await fetch(`/api/dtc/orders/${orderPatchId}`, {
          method: 'PATCH',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(orderPatchBody),
        })
        if (res.status === 401) {
          toast.error('Session expired. Sign in again.')
          return
        }
        const orderData = (await res.json().catch(() => ({}))) as { error?: string }
        if (!res.ok) throw new Error(orderData.error ?? 'Could not save row')

        if (ledgerPatchId) {
          const ledgerRes = await fetch(`/api/dtc/customer-intelligence/${ledgerPatchId}`, {
            method: 'PATCH',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(ledgerPatchBody),
          })
          if (ledgerRes.status === 401) {
            toast.error('Session expired. Sign in again.')
            return
          }
          if (!ledgerRes.ok) {
            const ledgerErr = (await ledgerRes.json().catch(() => ({}))) as { error?: string }
            console.warn('[submitEditRow] ledger PATCH', ledgerErr.error ?? ledgerRes.status)
          }
        }
      } else {
        res = await fetch(`/api/dtc/customer-intelligence/${editRow.id}`, {
          method: 'PATCH',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(ledgerPatchBody),
        })
        if (res.status === 401) {
          toast.error('Session expired. Sign in again.')
          return
        }
        const data = (await res.json().catch(() => ({}))) as { error?: string }
        if (!res.ok) throw new Error(data.error ?? 'Could not save row')
      }
      toast.success('Row updated')
      setEditOpen(false)
      setEditRow(null)
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not save row')
    } finally {
      setEditingRow(false)
    }
  }

  async function removeRow(
    r: Pick<CustomerIntelLedgerRow, 'id' | 'orderNumber' | 'engineMongoOrderId'>,
  ) {
    const label = r.orderNumber?.trim() ? `order ${r.orderNumber}` : 'this row'
    if (!window.confirm(`Delete ${label}? This cannot be undone.`)) return
    try {
      const id24 = (s: string) => {
        const t = s.trim()
        return /^[a-f\d]{24}$/i.test(t) ? t : ''
      }

      /** Canonical sell-out order in `dtc_orders` (restores inventory on delete). */
      const orderDeleteId = r.id.startsWith('order:')
        ? id24(r.id.slice('order:'.length))
        : id24(r.engineMongoOrderId ?? '')

      /** Ledger row in `dtc_customer_intelligence_ledger` (mirror or manual row). */
      const ledgerDeleteId = r.id.startsWith('order:') ? '' : id24(r.id)

      if (orderDeleteId) {
        const res = await fetch(`/api/dtc/orders/${orderDeleteId}`, {
          method: 'DELETE',
          credentials: 'include',
        })
        if (res.status === 401) {
          toast.error('Session expired')
          return
        }
        const data = (await res.json().catch(() => ({}))) as { error?: string }
        if (!res.ok) throw new Error(data.error ?? 'Could not delete order')
      }

      if (ledgerDeleteId && ledgerDeleteId !== orderDeleteId) {
        const res2 = await fetch(`/api/dtc/customer-intelligence/${ledgerDeleteId}`, {
          method: 'DELETE',
          credentials: 'include',
        })
        if (res2.status === 401) {
          toast.error('Session expired')
          return
        }
        if (!res2.ok && res2.status !== 404) {
          const data2 = (await res2.json().catch(() => ({}))) as { error?: string }
          throw new Error(data2.error ?? 'Could not delete ledger row')
        }
      }

      if (!orderDeleteId && !ledgerDeleteId) {
        throw new Error('Invalid row id — refresh the page and try again.')
      }

      toast.success('Deleted')
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete row')
    }
  }

  return (
    <div className="flex min-h-0 flex-col">
      <DtcPageHeader
        title={mode === 'orders-engine' ? 'Orders Engine' : 'Customer Intelligence'}
        description={
          mode === 'orders-engine'
            ? 'Add and manage sell-out orders using the Customer Intelligence headers (one row = one order).'
            : 'Customer list with totals from your sheet and from sell-out orders. Columns include name, phone, orders, billed, collected, location, returns, and first/last order dates.'
        }
        actions={
          <>
            {mode === 'orders-engine' ? (
              <Dialog open={newOrderOpen} onOpenChange={setNewOrderOpen}>
                <DialogTrigger asChild>
                  <Button size="sm" className="gap-1.5" type="button">
                    <Plus className="h-4 w-4" />
                    Add order
                  </Button>
                </DialogTrigger>
              <DialogContent className="!flex min-h-0 max-h-[90vh] flex-col overflow-hidden p-0 sm:max-w-3xl">
                <form onSubmit={submitNewOrder} className="flex min-h-0 flex-1 flex-col">
                  <DialogHeader className="shrink-0 space-y-2 border-b border-border px-6 pt-6 pb-4 pr-12 text-left">
                    <DialogTitle>Add order</DialogTitle>
                    <DialogDescription>Add an order row using the Customer Intelligence headers.</DialogDescription>
                  </DialogHeader>
                  <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
                    <div className="grid gap-4">
                      <div className="grid gap-4 sm:grid-cols-2">
                        <div className="space-y-2">
                          <Label htmlFor="oe-add-date">Date</Label>
                          <Input id="oe-add-date" type="date" value={newOrderForm.date} onChange={(e) => setNewOrderForm((f) => ({ ...f, date: e.target.value }))} />
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor="oe-add-orderno">Order #</Label>
                          <Input id="oe-add-orderno" value={newOrderForm.orderNumber} onChange={(e) => setNewOrderForm((f) => ({ ...f, orderNumber: e.target.value }))} />
                        </div>
                        <div className="space-y-2 sm:col-span-2">
                          <Label htmlFor="oe-add-customer">Customer Name</Label>
                          <DtcOrderCustomerField
                            id="oe-add-customer"
                            value={newOrderForm.customerName}
                            onChange={(customerName) => setNewOrderForm((f) => ({ ...f, customerName }))}
                            onPickCustomer={(hit) => setNewOrderForm((f) => ({ ...f, ...customerSearchToFormFields(hit) }))}
                            required
                          />
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor="oe-add-phone">Phone Number</Label>
                          <Input id="oe-add-phone" value={newOrderForm.phoneNumber} onChange={(e) => setNewOrderForm((f) => ({ ...f, phoneNumber: e.target.value }))} />
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor="oe-add-location">Location</Label>
                          <Input id="oe-add-location" value={newOrderForm.location} onChange={(e) => setNewOrderForm((f) => ({ ...f, location: e.target.value }))} />
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor="oe-add-rider">Rider Assigned</Label>
                          <Input id="oe-add-rider" value={newOrderForm.riderAssigned} onChange={(e) => setNewOrderForm((f) => ({ ...f, riderAssigned: e.target.value }))} />
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor="oe-add-amt">Amount to Collect (GHC)</Label>
                          <Input id="oe-add-amt" type="number" min={0} step="0.01" value={newOrderForm.amountToCollectGhs} onChange={(e) => setNewOrderForm((f) => ({ ...f, amountToCollectGhs: e.target.value }))} />
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor="oe-add-cash">Cash Collected (GHC)</Label>
                          <Input id="oe-add-cash" type="number" min={0} step="0.01" value={newOrderForm.cashCollectedGhs} onChange={(e) => setNewOrderForm((f) => ({ ...f, cashCollectedGhs: e.target.value }))} />
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor="oe-add-momo">MoMo Collected (GHC)</Label>
                          <Input id="oe-add-momo" type="number" min={0} step="0.01" value={newOrderForm.momoCollectedGhs} onChange={(e) => setNewOrderForm((f) => ({ ...f, momoCollectedGhs: e.target.value }))} />
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor="oe-add-paystack">Paystack Collected (GHC)</Label>
                          <Input id="oe-add-paystack" type="number" min={0} step="0.01" value={newOrderForm.paystackCollectedGhs} onChange={(e) => setNewOrderForm((f) => ({ ...f, paystackCollectedGhs: e.target.value }))} />
                        </div>
                        <div className="space-y-2 sm:col-span-2">
                          <Label htmlFor="oe-add-total">Total Collected (GHC)</Label>
                          <Input id="oe-add-total" type="number" min={0} step="0.01" value={newOrderForm.totalCollectedGhs} onChange={(e) => setNewOrderForm((f) => ({ ...f, totalCollectedGhs: e.target.value }))} />
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor="oe-add-paymethod">Payment Method</Label>
                          <Input id="oe-add-paymethod" value={newOrderForm.paymentMethod} onChange={(e) => setNewOrderForm((f) => ({ ...f, paymentMethod: e.target.value }))} />
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor="oe-add-status">Delivery Status</Label>
                          <Select
                            value={newOrderForm.deliveryStatus}
                            onValueChange={(v) => setNewOrderForm((f) => ({ ...f, deliveryStatus: v }))}
                          >
                            <SelectTrigger id="oe-add-status" className="w-full justify-between">
                              <SelectValue placeholder="Not set" />
                            </SelectTrigger>
                            <SelectContent className="z-[300]">
                              {DELIVERY_STATUS_OPTIONS.map((o) => (
                                <SelectItem key={o.value || 'blank'} value={o.value}>
                                  <span className="flex items-center gap-2">
                                    {deliveryStatusBadge(o.value)}
                                  </span>
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-2 sm:col-span-2">
                          <Label htmlFor="oe-add-remarks">Remarks</Label>
                          <Input id="oe-add-remarks" value={newOrderForm.remarks} onChange={(e) => setNewOrderForm((f) => ({ ...f, remarks: e.target.value }))} />
                        </div>
                        <div className="space-y-2 sm:col-span-2">
                          <Label htmlFor="oe-add-additional">Additional Remarks</Label>
                          <Input id="oe-add-additional" value={newOrderForm.additionalRemarks} onChange={(e) => setNewOrderForm((f) => ({ ...f, additionalRemarks: e.target.value }))} />
                        </div>
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-3">
                          <Label>Order items</Label>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              setNewOrderForm((f) => ({
                                ...f,
                                items: [...f.items, emptyDraftItem()],
                              }))
                            }
                          >
                            Add item
                          </Button>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          Open the product field, search by name or SKU, then pick from DTC Inventory. Use
                          Other (manual entry) for items not listed.
                        </p>
                        <div className="space-y-3">
                          {newOrderForm.items.map((it, idx) => (
                            <DtcOrderLineItemFields
                              key={idx}
                              idx={idx}
                              item={it}
                              catalog={inventoryPickerRows}
                              idPrefix="ci-new-order"
                              onPickChange={(i, value) =>
                                setNewOrderForm((f) => {
                                  const items = [...f.items]
                                  items[i] = applyInventoryPick(items[i], value, inventoryPickerRows)
                                  return { ...f, items }
                                })
                              }
                              onItemPatch={(i, patch) =>
                                setNewOrderForm((f) => {
                                  const items = [...f.items]
                                  items[i] = { ...items[i], ...patch }
                                  return { ...f, items }
                                })
                              }
                              onRemove={(i) =>
                                setNewOrderForm((f) => ({
                                  ...f,
                                  items: f.items.filter((_, i2) => i2 !== i),
                                }))
                              }
                              disableRemove={newOrderForm.items.length === 1}
                              showLineDiscount
                            />
                          ))}
                        </div>
                        {(() => {
                          const subtotal = newOrderForm.items.reduce((sum, it) => {
                            const money = draftLineMoney(it)
                            return money ? sum + money.gross : sum
                          }, 0)
                          const discount = newOrderForm.items.reduce((sum, it) => {
                            const money = draftLineMoney(it)
                            return money ? sum + money.discount : sum
                          }, 0)
                          const total = Math.max(0, subtotal - discount)
                          return (
                            <div className="rounded-lg border border-border/60 bg-muted/30 p-3">
                              <div className="ml-auto flex w-full max-w-xs flex-col gap-1 text-sm">
                                <div className="flex items-center justify-between gap-3">
                                  <span className="text-muted-foreground">Subtotal</span>
                                  <span className="tabular-nums">{formatGhs(subtotal)}</span>
                                </div>
                                <div className="flex items-center justify-between gap-3">
                                  <span className="text-muted-foreground">Discount</span>
                                  <span className="tabular-nums text-rose-600 dark:text-rose-400">
                                    {discount > 0 ? `−${formatGhs(discount)}` : formatGhs(0)}
                                  </span>
                                </div>
                                <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-1 font-medium">
                                  <span>Order total</span>
                                  <span className="tabular-nums">{formatGhs(total)}</span>
                                </div>
                              </div>
                            </div>
                          )
                        })()}
                      </div>
                    </div>
                  </div>
                  <DialogFooter className="shrink-0 gap-2 border-t bg-background px-6 py-4">
                    <Button type="button" variant="outline" onClick={() => setNewOrderOpen(false)}>Cancel</Button>
                    <Button type="submit" disabled={newOrderSubmitting}>
                      {newOrderSubmitting ? (
                        <>
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                          Saving…
                        </>
                      ) : (
                        'Add order'
                      )}
                    </Button>
                  </DialogFooter>
                </form>
              </DialogContent>
              </Dialog>
            ) : null}

            {mode === 'customer-intelligence' ? (
              <Button size="sm" className="gap-1.5" type="button" onClick={() => setCreateOpen(true)}>
                <Plus className="h-4 w-4" />
                Add customer
              </Button>
            ) : null}

            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              type="button"
              onClick={() => void load()}
              disabled={loading}
            >
              <RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} />
              Refresh
            </Button>

            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              type="button"
              onClick={handleExport}
              disabled={loading || customers.length === 0}
            >
              <Download className="h-4 w-4" />
              Export
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              type="button"
              onClick={handleExportExcel}
              disabled={loading || customers.length === 0}
            >
              <Download className="h-4 w-4" />
              Export Excel
            </Button>
          </>
        }
      />

      <div className="flex-1 space-y-6 p-4 sm:p-6 lg:p-8">
        {mode === 'orders-engine' ? (
          <>
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
              <OrdersEngineKpiCard
                label="Total orders"
                value={loading ? '—' : ordersEngineCards.totalOrders.toLocaleString()}
                subtitle={
                  loading
                    ? '—'
                    : `${ordersEngineCards.uniqueCustomers.toLocaleString()} unique customers (by phone)`
                }
                icon={ShoppingCart}
                iconWrapClass="bg-teal-500/10"
                iconClass="text-teal-600 dark:text-teal-400"
              />
              <OrdersEngineKpiCard
                label="Total collected"
                value={loading ? '—' : formatGhs(ordersEngineCards.totalCollected)}
                subtitle="Includes returned"
                icon={Wallet}
                iconWrapClass="bg-sky-500/10"
                iconClass="text-sky-600 dark:text-sky-400"
              />
              <OrdersEngineKpiCard
                label="Total earnings"
                value={loading ? '—' : formatGhs(ordersEngineCards.totalEarnings)}
                subtitle="Collected − returns"
                icon={Banknote}
                iconWrapClass="bg-cyan-500/10"
                iconClass="text-cyan-600 dark:text-cyan-400"
              />
              <OrdersEngineKpiCard
                label="Profit"
                value={loading ? '—' : formatGhs(ordersEngineCards.profitGhs)}
                subtitle={
                  loading
                    ? 'Collected − cost'
                    : ordersEngineCards.ordersWithoutProducts > 0
                      ? `${ordersEngineCards.ordersWithoutProducts.toLocaleString()} orders have no products`
                      : ordersEngineCards.uncostedLines > 0
                        ? `${ordersEngineCards.uncostedLines} line${ordersEngineCards.uncostedLines === 1 ? '' : 's'} have no cost`
                        : 'Collected − cost'
                }
                icon={TrendingUp}
                iconWrapClass="bg-emerald-500/10"
                iconClass="text-emerald-600 dark:text-emerald-400"
              />
              <OrdersEngineKpiCard
                label="Returned"
                value={
                  loading ? '—' : ordersEngineCards.returnedCount.toLocaleString()
                }
                subtitle="Count of returned rows"
                icon={RotateCcw}
                iconWrapClass="bg-slate-500/10"
                iconClass="text-slate-600 dark:text-slate-400"
              />
            </div>

            <Card className="dashboard-card p-4 sm:p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold text-foreground">Collection progress</p>
                  <p className="text-xs text-muted-foreground">
                    {describeActiveRange(rangePreset, rangeFrom, rangeTo)}
                  </p>
                </div>
                <p className="text-xl font-bold tabular-nums text-foreground">
                  {loading || ordersEngineCards.collectionRatePct === null
                    ? '—'
                    : `${ordersEngineCards.collectionRatePct.toFixed(1)}%`}
                </p>
              </div>
              <div className="h-2.5 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary transition-all duration-300"
                  style={{
                    width:
                      loading || ordersEngineCards.collectionRatePct === null
                        ? '0%'
                        : `${Math.min(100, ordersEngineCards.collectionRatePct)}%`,
                  }}
                />
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                {loading
                  ? 'Updating metrics…'
                  : `${displayRows.length.toLocaleString()} orders in view · ${formatGhs(ordersEngineCards.outstandingGhs)} still to collect`}
              </p>
            </Card>

            <Card className="dashboard-card p-4 sm:p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <SlidersHorizontal className="h-4 w-4 text-muted-foreground" />
                  <h2 className="text-sm font-semibold text-foreground">Filter & sort</h2>
                </div>
                {query || rangePreset !== 'all' || rangeFrom || rangeTo || sortBy !== 'date' ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setQuery('')
                      setRangePreset('all')
                      setRangeFrom('')
                      setRangeTo('')
                      setSortBy('date')
                    }}
                  >
                    Reset filters
                  </Button>
                ) : null}
              </div>
              <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
                <div className="space-y-2">
                  <Label htmlFor="customer-search" className="text-muted-foreground">
                    Search orders
                  </Label>
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      id="customer-search"
                      placeholder="Customer, phone, order #, rider, location…"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      className="pl-9"
                    />
                  </div>
                </div>
                <div className="flex flex-wrap items-end gap-3">
                  <div className="w-full space-y-2 sm:w-[200px]">
                    <Label className="text-muted-foreground">Date range</Label>
                    <Select value={rangePreset} onValueChange={(v) => setRangePreset(v as RangePreset)}>
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder="Select range" />
                      </SelectTrigger>
                      <SelectContent className="z-[300]">
                        <SelectItem value="all">All time</SelectItem>
                        <SelectItem value="7d">Last 7 days</SelectItem>
                        <SelectItem value="1m">Last 1 month</SelectItem>
                        <SelectItem value="3m">Last 3 months</SelectItem>
                        <SelectItem value="6m">Last 6 months</SelectItem>
                        <SelectItem value="12m">Last 12 months</SelectItem>
                        <SelectItem value="custom">Custom…</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  {rangePreset === 'custom' ? (
                    <>
                      <Input
                        type="date"
                        value={rangeFrom}
                        onChange={(e) => setRangeFrom(e.target.value)}
                        className="w-[10.5rem]"
                      />
                      <span className="pb-2 text-xs text-muted-foreground">to</span>
                      <Input
                        type="date"
                        value={rangeTo}
                        onChange={(e) => setRangeTo(e.target.value)}
                        className="w-[10.5rem]"
                      />
                    </>
                  ) : null}
                  <div className="w-full space-y-2 sm:w-44">
                    <Label htmlFor="customer-sort" className="text-muted-foreground">
                      Sort by
                    </Label>
                    <Select value={sortBy} onValueChange={(v) => setSortBy(v as CustomerSortKey)}>
                      <SelectTrigger id="customer-sort" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="z-[300]">
                        <SelectItem value="date">Date (recent first)</SelectItem>
                        <SelectItem value="amountToCollect">Amount to collect (high first)</SelectItem>
                        <SelectItem value="totalCollected">Total collected (high first)</SelectItem>
                        <SelectItem value="name">Customer name (A–Z)</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </div>
            </Card>
          </>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card className="p-4">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Customers tracked
              </p>
              <p className="mt-2 text-2xl font-bold">
                {loading ? '—' : totals.totalCustomers.toLocaleString()}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">Unique customer names</p>
            </Card>
            <Card className="p-4">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Avg total billed
              </p>
              <p className="mt-2 text-2xl font-bold">
                {loading ? '—' : formatGhs(customerIntelCards.avgTotalBilled)}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">Per customer (sheet or orders)</p>
            </Card>
            <Card className="p-4 border-l-4 border-l-indigo-600">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                High billed
              </p>
              <p className="mt-2 text-2xl font-bold">
                {loading ? '—' : customerIntelCards.highBilled}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">Billed ≥ GHS 2,000 or 10+ orders</p>
            </Card>
            <Card className="p-4 border-l-4 border-l-red-600">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                At risk
              </p>
              <p className="mt-2 text-2xl font-bold">
                {loading ? '—' : `${(Math.round(customerIntelCards.atRiskPct * 10) / 10).toFixed(1)}%`}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {loading ? '—' : `${customerIntelCards.atRisk.toLocaleString()} customers`} · No order in 60+ days
              </p>
            </Card>
          </div>
        )}

        {mode !== 'orders-engine' ? (
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="max-w-md flex-1 space-y-2">
            <Label htmlFor="customer-search" className="text-muted-foreground">
              Search customers
            </Label>
            <Input
              id="customer-search"
              placeholder="Customer name…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="flex flex-wrap items-end gap-3 sm:justify-end">
            <div className="flex w-full flex-col gap-2 sm:w-auto">
              <Label className="text-muted-foreground">Date range</Label>
              <div className="flex flex-wrap items-end gap-2">
                <div className="w-full sm:w-[200px]">
                  <Select value={rangePreset} onValueChange={(v) => setRangePreset(v as RangePreset)}>
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="Select range" />
                    </SelectTrigger>
                    <SelectContent className="z-[300]">
                      <SelectItem value="all">All time</SelectItem>
                      <SelectItem value="7d">Last 7 days</SelectItem>
                      <SelectItem value="1m">Last 1 month</SelectItem>
                      <SelectItem value="3m">Last 3 months</SelectItem>
                      <SelectItem value="6m">Last 6 months</SelectItem>
                      <SelectItem value="12m">Last 12 months</SelectItem>
                      <SelectItem value="custom">Custom…</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {rangePreset === 'custom' ? (
                  <>
                    <Input
                      type="date"
                      value={rangeFrom}
                      onChange={(e) => setRangeFrom(e.target.value)}
                      className="w-[10.5rem]"
                    />
                    <span className="text-xs text-muted-foreground">to</span>
                    <Input
                      type="date"
                      value={rangeTo}
                      onChange={(e) => setRangeTo(e.target.value)}
                      className="w-[10.5rem]"
                    />
                  </>
                ) : null}

                {(rangePreset !== 'all' || rangeFrom || rangeTo) && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setRangePreset('all')
                      setRangeFrom('')
                      setRangeTo('')
                    }}
                  >
                    Clear
                  </Button>
                )}
              </div>
            </div>
            <div className="w-full min-w-[10rem] space-y-2 sm:w-44">
              <Label htmlFor="customer-sort" className="text-muted-foreground">
                Sort by
              </Label>
              <Select value={sortBy} onValueChange={(v) => setSortBy(v as CustomerSortKey)}>
                <SelectTrigger id="customer-sort" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="z-[300]">
                  <SelectItem value="date">Date (recent first)</SelectItem>
                  <SelectItem value="amountToCollect">Amount to collect (high first)</SelectItem>
                  <SelectItem value="totalCollected">Total collected (high first)</SelectItem>
                  <SelectItem value="name">Customer name (A–Z)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {query ? (
              <Button type="button" variant="ghost" size="sm" onClick={() => setQuery('')}>
                Clear search
              </Button>
            ) : null}
          </div>
        </div>
        ) : null}

        <Card className={cn('overflow-hidden p-0', mode === 'orders-engine' ? 'dashboard-card' : '')}>
          <div className="border-b border-border/60 px-4 py-3 sm:px-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-foreground">
                  {mode === 'orders-engine' ? 'Orders list' : 'Customer list'}
                </h2>
                {mode === 'orders-engine' && !loading ? (
                  <Badge variant="secondary" className="tabular-nums">
                    {displayRows.length.toLocaleString()}
                  </Badge>
                ) : null}
              </div>
              {mode !== 'orders-engine' ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={load}
                disabled={loading}
                className="gap-2"
              >
                {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                Refresh
              </Button>
              ) : null}
            </div>
          </div>

          {loading ? (
            <div className="flex items-center justify-center gap-2 py-16 text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin" />
              {mode === 'orders-engine' ? 'Loading orders…' : 'Loading customers…'}
            </div>
          ) : (mode === 'orders-engine' ? displayRows.length === 0 : displayCustomers.length === 0) ? (
            <div className="p-6">
              <Empty className="border-0 p-0">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    {mode === 'orders-engine' ? (
                      <ShoppingCart className="h-6 w-6" />
                    ) : (
                      <Users className="h-6 w-6" />
                    )}
                  </EmptyMedia>
                  <EmptyTitle>
                    {mode === 'orders-engine'
                      ? ledgerRows.length === 0
                        ? 'No orders yet'
                        : 'No orders match your filters'
                      : customers.length === 0
                        ? 'No customers yet'
                        : 'No matches'}
                  </EmptyTitle>
                  <EmptyDescription>
                    {mode === 'orders-engine'
                      ? ledgerRows.length === 0
                        ? 'Use Add order to create your first sell-out order row.'
                        : 'Try adjusting search, date range, or reset filters.'
                      : customers.length === 0
                        ? 'Use Add customer to create a record, or wait until customer data is available. Sell-out orders stay in Orders.'
                        : 'Try a different search term.'}
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            </div>
          ) : (
            <div className="overflow-x-auto">
            {mode === 'orders-engine' ? (
              <Table>
                <TableHeader className="sticky top-0 z-10 bg-card">
                  <TableRow>
                    <TableHead className="w-10 min-w-10 text-right tabular-nums text-muted-foreground">#</TableHead>
                    <TableHead className="whitespace-nowrap">Date</TableHead>
                    <TableHead className="whitespace-nowrap">Orders (count)</TableHead>
                    <TableHead className="min-w-[10rem] whitespace-nowrap">Customer Name</TableHead>
                    <TableHead className="min-w-[7rem] whitespace-nowrap">Phone Number</TableHead>
                    <TableHead className="min-w-[8rem] whitespace-nowrap">Location</TableHead>
                    <TableHead className="min-w-[8rem] whitespace-nowrap">Rider Assigned</TableHead>
                    <TableHead className="min-w-[12rem] whitespace-nowrap">Items ordered</TableHead>
                    <TableHead className="text-right whitespace-nowrap">Amount to Collect (GHC)</TableHead>
                    <TableHead className="text-right whitespace-nowrap">Cash Collected (GHC)</TableHead>
                    <TableHead className="text-right whitespace-nowrap">MoMo Collected (GHC)</TableHead>
                    <TableHead className="text-right whitespace-nowrap">Paystack Collected (GHC)</TableHead>
                    <TableHead className="text-right whitespace-nowrap">Total Collected (GHC)</TableHead>
                    <TableHead className="whitespace-nowrap">Payment Method</TableHead>
                    <TableHead className="whitespace-nowrap">Delivery Status</TableHead>
                    <TableHead className="min-w-[12rem] whitespace-nowrap">Remarks</TableHead>
                    <TableHead className="min-w-[12rem] whitespace-nowrap">Additional Remarks</TableHead>
                    <TableHead className="w-[64px] text-right" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {displayRows.map((c, i) => {
                    return (
                      <TableRow key={c.id}>
                        <TableCell className="text-right text-muted-foreground tabular-nums text-sm">
                          {i + 1}
                        </TableCell>
                        <TableCell className="text-muted-foreground whitespace-nowrap">
                          {fmtTableDate(ledgerRowDateYmd(c))}
                        </TableCell>
                        <TableCell className="text-muted-foreground tabular-nums whitespace-nowrap">
                          1
                        </TableCell>
                        <TableCell className="font-medium whitespace-nowrap">{c.customerName}</TableCell>
                        <TableCell className="text-muted-foreground tabular-nums whitespace-nowrap">
                          {c.phoneNumber || '—'}
                        </TableCell>
                        <TableCell className="text-muted-foreground whitespace-nowrap">
                          {c.location || '—'}
                        </TableCell>
                        <TableCell className="text-muted-foreground whitespace-nowrap">
                          {c.riderAssigned || '—'}
                        </TableCell>
                        <TableCell className="max-w-[18rem] truncate text-muted-foreground" title={c.itemsOrdered}>
                          {c.itemsOrdered || '—'}
                        </TableCell>
                        <TableCell className="text-right tabular-nums whitespace-nowrap">
                          {formatGhs(c.amountToCollectGhs)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums whitespace-nowrap">
                          {formatGhs(c.cashCollectedGhs)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums whitespace-nowrap">
                          {formatGhs(c.momoCollectedGhs)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums whitespace-nowrap">
                          {formatGhs(c.paystackCollectedGhs)}
                        </TableCell>
                        <TableCell className="text-right font-medium tabular-nums whitespace-nowrap">
                          {formatGhs(c.totalCollectedGhs)}
                        </TableCell>
                        <TableCell className="text-muted-foreground whitespace-nowrap">
                          {c.paymentMethod || '—'}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">{deliveryStatusBadge(c.deliveryStatus)}</TableCell>
                        <TableCell className="max-w-[18rem] truncate text-muted-foreground" title={c.remarks}>
                          {c.remarks || '—'}
                        </TableCell>
                        <TableCell
                          className="max-w-[18rem] truncate text-muted-foreground"
                          title={c.additionalRemarks}
                        >
                          {c.additionalRemarks || '—'}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex justify-end gap-1">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              onClick={() => openEditRow(c)}
                              aria-label="Edit row"
                            >
                              <Pencil className="h-4 w-4" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 text-destructive hover:text-destructive"
                              onClick={() => removeRow(c)}
                              aria-label="Delete row"
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10 min-w-10 text-right tabular-nums text-muted-foreground">#</TableHead>
                    <TableHead className="min-w-[10rem] whitespace-nowrap">Customer Name</TableHead>
                    <TableHead className="min-w-[7rem] whitespace-nowrap">Phone Number</TableHead>
                    <TableHead className="min-w-[8rem] whitespace-nowrap">Location</TableHead>
                    <TableHead className="text-right whitespace-nowrap">Orders</TableHead>
                    <TableHead className="text-right whitespace-nowrap">Total billed</TableHead>
                    <TableHead className="text-right whitespace-nowrap">Total collected</TableHead>
                    <TableHead className="text-right whitespace-nowrap">Returned</TableHead>
                    <TableHead className="whitespace-nowrap">First order</TableHead>
                    <TableHead className="whitespace-nowrap">Last order</TableHead>
                    <TableHead className="whitespace-nowrap">Segment</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {displayCustomers.map((c, i) => (
                    <TableRow key={c.id}>
                      <TableCell className="text-right text-muted-foreground tabular-nums text-sm">
                        {i + 1}
                      </TableCell>
                      <TableCell className="font-medium whitespace-nowrap">{c.customerName}</TableCell>
                      <TableCell className="text-muted-foreground tabular-nums whitespace-nowrap">
                        {c.phoneNumber || '—'}
                      </TableCell>
                      <TableCell className="text-muted-foreground whitespace-nowrap">
                        {c.location || '—'}
                      </TableCell>
                      <TableCell className="text-right tabular-nums whitespace-nowrap">
                        {Number(c.totalOrders ?? 0).toLocaleString()}
                      </TableCell>
                      <TableCell className="text-right tabular-nums whitespace-nowrap">
                        {formatGhs(Number(c.totalBilled ?? 0))}
                      </TableCell>
                      <TableCell className="text-right tabular-nums whitespace-nowrap">
                        {formatGhs(Number(c.totalCollected ?? 0))}
                      </TableCell>
                      <TableCell className="text-right tabular-nums whitespace-nowrap">
                        {Number(c.returned ?? 0).toLocaleString()}
                      </TableCell>
                      <TableCell className="text-muted-foreground whitespace-nowrap">
                        {c.firstOrderDate ? fmtTableDate(c.firstOrderDate) : '—'}
                      </TableCell>
                      <TableCell className="text-muted-foreground whitespace-nowrap">
                        {c.lastOrderDate ? fmtTableDate(c.lastOrderDate) : '—'}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <Badge variant="outline" className="font-normal">
                          {c.segment || c.computedSegment}
                        </Badge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            </div>
          )}
        </Card>
      </div>

      <Dialog
        open={editOpen}
        onOpenChange={(open) => {
          setEditOpen(open)
          if (!open) setEditRow(null)
        }}
      >
        <DialogContent className="!flex min-h-0 max-h-[90vh] flex-col overflow-hidden p-0 sm:max-w-3xl">
          <form onSubmit={submitEditRow} className="flex min-h-0 flex-1 flex-col">
            <DialogHeader className="shrink-0 space-y-2 border-b border-border px-6 pt-6 pb-4 pr-12 text-left">
              <DialogTitle>Edit row</DialogTitle>
              <DialogDescription>Updates the Customer Intelligence row.</DialogDescription>
            </DialogHeader>
            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="ci-edit-date">Date</Label>
                  <Input
                    id="ci-edit-date"
                    type="date"
                    value={editForm.date}
                    onChange={(e) => setEditForm((f) => ({ ...f, date: e.target.value }))}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ci-edit-order">Order #</Label>
                  <Input
                    id="ci-edit-order"
                    value={editForm.orderNumber}
                    onChange={(e) => setEditForm((f) => ({ ...f, orderNumber: e.target.value }))}
                  />
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="ci-edit-items">Items ordered</Label>
                  <Input
                    id="ci-edit-items"
                    value={editForm.itemsOrdered}
                    onChange={(e) => setEditForm((f) => ({ ...f, itemsOrdered: e.target.value }))}
                    placeholder="e.g. Toothpaste, Mouthwash"
                  />
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <div className="flex items-center justify-between gap-3">
                    <Label>Order items</Label>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        setEditForm((f) => ({
                          ...f,
                          items: [...f.items, emptyDraftItem()],
                        }))
                      }
                    >
                      Add item
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    If “Items ordered” is empty, we auto-fill it from these items. Open the product field to
                    search DTC Inventory, or use Other (manual entry).
                  </p>
                  <div className="space-y-3">
                    {editForm.items.map((it, idx) => (
                      <DtcOrderLineItemFields
                        key={idx}
                        idx={idx}
                        item={it}
                        catalog={inventoryPickerRows}
                        idPrefix="ci-edit-order"
                        onPickChange={(i, value) =>
                          setEditForm((f) => {
                            const items = [...f.items]
                            items[i] = applyInventoryPick(items[i], value, inventoryPickerRows)
                            return { ...f, items }
                          })
                        }
                        onItemPatch={(i, patch) =>
                          setEditForm((f) => {
                            const items = [...f.items]
                            items[i] = { ...items[i], ...patch }
                            return { ...f, items }
                          })
                        }
                        onRemove={(i) =>
                          setEditForm((f) => ({
                            ...f,
                            items: f.items.filter((_, i2) => i2 !== i),
                          }))
                        }
                        disableRemove={editForm.items.length === 1}
                        showLineDiscount
                      />
                    ))}
                  </div>
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="ci-edit-name">Customer Name</Label>
                  <Input
                    id="ci-edit-name"
                    value={editForm.customerName}
                    onChange={(e) => setEditForm((f) => ({ ...f, customerName: e.target.value }))}
                    required
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ci-edit-phone">Phone Number</Label>
                  <Input
                    id="ci-edit-phone"
                    value={editForm.phoneNumber}
                    onChange={(e) => setEditForm((f) => ({ ...f, phoneNumber: e.target.value }))}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ci-edit-location">Location</Label>
                  <Input
                    id="ci-edit-location"
                    value={editForm.location}
                    onChange={(e) => setEditForm((f) => ({ ...f, location: e.target.value }))}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ci-edit-rider">Rider Assigned</Label>
                  <Input
                    id="ci-edit-rider"
                    value={editForm.riderAssigned}
                    onChange={(e) => setEditForm((f) => ({ ...f, riderAssigned: e.target.value }))}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ci-edit-amt">Amount to Collect (GHC)</Label>
                  <Input
                    id="ci-edit-amt"
                    type="number"
                    min={0}
                    step="0.01"
                    value={editForm.amountToCollectGhs}
                    onChange={(e) =>
                      setEditForm((f) => ({ ...f, amountToCollectGhs: e.target.value }))
                    }
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ci-edit-cash">Cash Collected (GHC)</Label>
                  <Input
                    id="ci-edit-cash"
                    type="number"
                    min={0}
                    step="0.01"
                    value={editForm.cashCollectedGhs}
                    onChange={(e) => setEditForm((f) => ({ ...f, cashCollectedGhs: e.target.value }))}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ci-edit-momo">MoMo Collected (GHC)</Label>
                  <Input
                    id="ci-edit-momo"
                    type="number"
                    min={0}
                    step="0.01"
                    value={editForm.momoCollectedGhs}
                    onChange={(e) => setEditForm((f) => ({ ...f, momoCollectedGhs: e.target.value }))}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ci-edit-paystack">Paystack Collected (GHC)</Label>
                  <Input
                    id="ci-edit-paystack"
                    type="number"
                    min={0}
                    step="0.01"
                    value={editForm.paystackCollectedGhs}
                    onChange={(e) =>
                      setEditForm((f) => ({ ...f, paystackCollectedGhs: e.target.value }))
                    }
                  />
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="ci-edit-total">Total Collected (GHC)</Label>
                  <Input
                    id="ci-edit-total"
                    type="number"
                    min={0}
                    step="0.01"
                    value={editForm.totalCollectedGhs}
                    onChange={(e) =>
                      setEditForm((f) => ({ ...f, totalCollectedGhs: e.target.value }))
                    }
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ci-edit-paymethod">Payment Method</Label>
                  <Input
                    id="ci-edit-paymethod"
                    value={editForm.paymentMethod}
                    onChange={(e) => setEditForm((f) => ({ ...f, paymentMethod: e.target.value }))}
                    placeholder="e.g. MoMo, Cash, Pay on delivery"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ci-edit-status">Delivery Status</Label>
                  <Select
                    value={editForm.deliveryStatus || DELIVERY_STATUS_NONE}
                    onValueChange={(v) => setEditForm((f) => ({ ...f, deliveryStatus: v }))}
                  >
                    <SelectTrigger id="ci-edit-status" className="w-full justify-between">
                      <SelectValue placeholder="Not set" />
                    </SelectTrigger>
                    <SelectContent className="z-[300]">
                      {DELIVERY_STATUS_OPTIONS.map((o) => (
                        <SelectItem key={o.value || 'blank'} value={o.value}>
                          <span className="flex items-center gap-2">
                            {deliveryStatusBadge(o.value)}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="ci-edit-remarks">Remarks</Label>
                  <Input
                    id="ci-edit-remarks"
                    value={editForm.remarks}
                    onChange={(e) => setEditForm((f) => ({ ...f, remarks: e.target.value }))}
                  />
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="ci-edit-additional">Additional Remarks</Label>
                  <Input
                    id="ci-edit-additional"
                    value={editForm.additionalRemarks}
                    onChange={(e) => setEditForm((f) => ({ ...f, additionalRemarks: e.target.value }))}
                  />
                </div>
              </div>
            </div>
            <DialogFooter className="shrink-0 border-t bg-background px-6 py-4">
              <Button
                type="button"
                variant="outline"
                onClick={() => setEditOpen(false)}
                disabled={editingRow}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={editingRow}>
                {editingRow ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Saving…
                  </>
                ) : (
                  'Save changes'
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:max-w-2xl">
          <form onSubmit={handleCreateCustomer}>
            <DialogHeader>
              <DialogTitle>Add customer</DialogTitle>
              <DialogDescription>
                Add a Customer Intelligence row (same columns and order as the table).
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-4 py-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="ci-create-date">Date</Label>
                  <Input
                    id="ci-create-date"
                    type="date"
                    value={createForm.date}
                    onChange={(e) => setCreateForm((f) => ({ ...f, date: e.target.value }))}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ci-create-order">Order #</Label>
                  <Input
                    id="ci-create-order"
                    value={createForm.orderNumber}
                    onChange={(e) => setCreateForm((f) => ({ ...f, orderNumber: e.target.value }))}
                  />
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="ci-create-items">Items ordered</Label>
                  <Input
                    id="ci-create-items"
                    value={createForm.itemsOrdered}
                    onChange={(e) => setCreateForm((f) => ({ ...f, itemsOrdered: e.target.value }))}
                    placeholder="e.g. Toothpaste, Mouthwash"
                  />
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="ci-create-name">Customer Name</Label>
                  <Input
                    id="ci-create-name"
                    value={createForm.customerName}
                    onChange={(e) => setCreateForm((f) => ({ ...f, customerName: e.target.value }))}
                    required
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ci-create-phone">Phone Number</Label>
                  <Input
                    id="ci-create-phone"
                    value={createForm.phoneNumber}
                    onChange={(e) => setCreateForm((f) => ({ ...f, phoneNumber: e.target.value }))}
                    inputMode="tel"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ci-create-location">Location</Label>
                  <Input
                    id="ci-create-location"
                    value={createForm.location}
                    onChange={(e) => setCreateForm((f) => ({ ...f, location: e.target.value }))}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ci-create-rider">Rider Assigned</Label>
                  <Input
                    id="ci-create-rider"
                    value={createForm.riderAssigned}
                    onChange={(e) => setCreateForm((f) => ({ ...f, riderAssigned: e.target.value }))}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ci-create-amt">Amount to Collect (GHC)</Label>
                  <Input
                    id="ci-create-amt"
                    type="number"
                    min={0}
                    step="0.01"
                    value={createForm.amountToCollectGhs}
                    onChange={(e) => setCreateForm((f) => ({ ...f, amountToCollectGhs: e.target.value }))}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ci-create-cash">Cash Collected (GHC)</Label>
                  <Input
                    id="ci-create-cash"
                    type="number"
                    min={0}
                    step="0.01"
                    value={createForm.cashCollectedGhs}
                    onChange={(e) => setCreateForm((f) => ({ ...f, cashCollectedGhs: e.target.value }))}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ci-create-momo">MoMo Collected (GHC)</Label>
                  <Input
                    id="ci-create-momo"
                    type="number"
                    min={0}
                    step="0.01"
                    value={createForm.momoCollectedGhs}
                    onChange={(e) => setCreateForm((f) => ({ ...f, momoCollectedGhs: e.target.value }))}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ci-create-paystack">Paystack Collected (GHC)</Label>
                  <Input
                    id="ci-create-paystack"
                    type="number"
                    min={0}
                    step="0.01"
                    value={createForm.paystackCollectedGhs}
                    onChange={(e) => setCreateForm((f) => ({ ...f, paystackCollectedGhs: e.target.value }))}
                  />
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="ci-create-total">Total Collected (GHC)</Label>
                  <Input
                    id="ci-create-total"
                    type="number"
                    min={0}
                    step="0.01"
                    value={createForm.totalCollectedGhs}
                    onChange={(e) => setCreateForm((f) => ({ ...f, totalCollectedGhs: e.target.value }))}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ci-create-paymethod">Payment Method</Label>
                  <Input
                    id="ci-create-paymethod"
                    value={createForm.paymentMethod}
                    onChange={(e) => setCreateForm((f) => ({ ...f, paymentMethod: e.target.value }))}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ci-create-status">Delivery Status</Label>
                  <Input
                    id="ci-create-status"
                    value={createForm.deliveryStatus}
                    onChange={(e) => setCreateForm((f) => ({ ...f, deliveryStatus: e.target.value }))}
                  />
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="ci-create-remarks">Remarks</Label>
                  <Input
                    id="ci-create-remarks"
                    value={createForm.remarks}
                    onChange={(e) => setCreateForm((f) => ({ ...f, remarks: e.target.value }))}
                  />
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="ci-create-additional">Additional Remarks</Label>
                  <Input
                    id="ci-create-additional"
                    value={createForm.additionalRemarks}
                    onChange={(e) => setCreateForm((f) => ({ ...f, additionalRemarks: e.target.value }))}
                  />
                </div>
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={creating}>
                {creating ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Saving…
                  </>
                ) : (
                  'Add row'
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}

