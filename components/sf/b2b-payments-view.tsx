'use client'

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { format, startOfDay, endOfDay, subDays } from 'date-fns'
import {
  Banknote,
  Download,
  Eye,
  ExternalLink,
  Loader2,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'
import * as XLSX from 'xlsx'
import { SfPageHeader } from '@/components/sf/sf-page-header'
import { Button } from '@/components/ui/button'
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
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from '@/components/ui/empty'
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
import { Textarea } from '@/components/ui/textarea'
import { formatGhs } from '@/lib/dtc-orders'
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

function invoiceDraftTotals(items: DtcOrderLineDraftItem[]) {
  let gross = 0
  let discount = 0
  let lines = 0
  for (const it of items) {
    if (!it.name.trim()) continue
    const money = draftLineMoney(it)
    if (!money) continue
    lines += 1
    gross += money.gross
    discount += money.discount
  }
  return { lines, gross, discount, net: Math.max(0, gross - discount) }
}

function invoiceItemsFromDraft(items: DtcOrderLineDraftItem[]) {
  return items.flatMap((it) => {
    const money = draftLineMoney(it)
    if (!money || !it.name.trim()) return []
    const invId = inventoryItemIdForOrderPayload(it)
    return [
      {
        name: it.name.trim(),
        qty: money.qty,
        unitPriceGhs: money.unitPrice,
        ...(money.discount > 0 ? { discountGhs: money.discount } : {}),
        ...(it.sku.trim() ? { sku: it.sku.trim() } : {}),
        ...(invId ? { inventoryItemId: invId } : {}),
      },
    ]
  })
}

function sfInventoryJsonToPickerRaw(rows: unknown[]): unknown[] {
  return rows.map((x) => {
    if (!x || typeof x !== 'object') return x
    const o = x as Record<string, unknown>
    const rep = typeof o.repName === 'string' ? o.repName.trim() : ''
    return { ...o, warehouse: rep || 'Retail' }
  })
}

const B2B_LINE_PICKER_COPY = {
  productPickerLabel: 'Product (retail inventory)',
  triggerPlaceholder: 'Search or pick a retail stock line…',
  emptyCatalogHint:
    'No retail inventory loaded. Open Sales Force → Wholesale Inventory (or Retail Inventory), then try again.',
  catalogGroupHeading: 'Retail / wholesale stock',
} as const

const B2B_OUTLET_CUSTOM = '__b2b_outlet_custom__'

type OutletOption = {
  id: string
  name: string
  isActive: boolean
  region: string | null
}

type PaymentEvent = {
  id: string
  amountGhs: number
  paidAt: string
  paymentMethod: 'momo' | 'cash' | 'bank_transfer' | 'cheque' | null
  note: string | null
  createdAt: string
}

type CollectionRow = {
  id: string
  outletName: string
  invoiceNumber: string
  invoiceAt: string | null
  amountGhs: number
  discountGhs: number
  paidGhs: number
  paidAt: string | null
  balanceGhs: number
  paymentMethod: 'momo' | 'cash' | 'bank_transfer' | 'cheque' | null
  payments: PaymentEvent[]
  items: {
    name: string
    sku?: string
    qty: number
    unitPriceGhs: number
    discountGhs?: number
    inventoryItemId?: string
  }[]
  dueAt: string | null
  repName: string | null
  status: 'paid' | 'overdue' | 'open'
  notes: string | null
  createdAt: string
  updatedAt: string
}

type B2bPaymentsKpis = {
  invoicedGhs: number
  paidGhs: number
  outstandingGhs: number
  overdueGhs: number
  collectionRatePct: number | null
  totalInvoices: number
}

const PERIOD_OPTIONS = [0, 7, 14, 30, 60, 90] as const

type RangePreset = 'all' | 'today' | '7' | '14' | '30' | '60' | '90' | 'custom'

function toDateInputValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** Inclusive local-day bounds → ISO for the API. */
function localDateInputToRangeIso(startYmd: string, endYmd: string): { start: string; end: string } | null {
  const startParts = startYmd.trim().split('-').map(Number)
  const endParts = endYmd.trim().split('-').map(Number)
  if (startParts.length !== 3 || endParts.length !== 3) return null
  const [sy, sm, sd] = startParts
  const [ey, em, ed] = endParts
  if (!sy || !sm || !sd || !ey || !em || !ed) return null
  const start = startOfDay(new Date(sy, sm - 1, sd))
  const end = endOfDay(new Date(ey, em - 1, ed))
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null
  if (start.getTime() > end.getTime()) return null
  return { start: start.toISOString(), end: end.toISOString() }
}

function dateToIsoNoon(value: string): string | undefined {
  const v = value.trim()
  if (!v) return undefined
  const [y, m, d] = v.split('-').map(Number)
  if (!y || !m || !d) return undefined
  return new Date(y, m - 1, d, 12, 0, 0).toISOString()
}

function isoToDateInput(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function emptyForm() {
  return {
    outletName: '',
    invoiceNumber: '',
    invoiceDate: '',
    amountGhs: '',
    discountGhs: '',
    paidGhs: '',
    paidDate: '',
    paymentMethod: 'momo' as const,
    dueDate: '',
    repName: '',
    notes: '',
    items: [] as DtcOrderLineDraftItem[],
  }
}

function todayLocalYmd() {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function emptyPaymentForm() {
  return {
    amountGhs: '',
    paidDate: todayLocalYmd(),
    paymentMethod: 'momo' as 'momo' | 'cash' | 'bank_transfer' | 'cheque',
    note: '',
  }
}

export function B2bPaymentsView() {
  const [loading, setLoading] = useState(true)
  const [collections, setCollections] = useState<CollectionRow[]>([])
  const [kpis, setKpis] = useState<B2bPaymentsKpis | null>(null)
  const [rangePreset, setRangePreset] = useState<RangePreset>('30')
  const [customOpen, setCustomOpen] = useState(false)
  const [rangeStart, setRangeStart] = useState(() => toDateInputValue(subDays(new Date(), 30)))
  const [rangeEnd, setRangeEnd] = useState(() => toDateInputValue(new Date()))
  const [customDraft, setCustomDraft] = useState(() => ({
    start: toDateInputValue(subDays(new Date(), 30)),
    end: toDateInputValue(new Date()),
  }))
  const [query, setQuery] = useState('')
  const [importing, setImporting] = useState(false)

  const [createOpen, setCreateOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [form, setForm] = useState(emptyForm)
  const [outletsLoading, setOutletsLoading] = useState(true)
  const [outlets, setOutlets] = useState<OutletOption[]>([])
  const [createOutletMode, setCreateOutletMode] = useState<'select' | 'custom'>('select')
  const [editOutletMode, setEditOutletMode] = useState<'select' | 'custom'>('select')

  const [editOpen, setEditOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const [editId, setEditId] = useState<string | null>(null)
  const [editForm, setEditForm] = useState(emptyForm)

  const [itemsOpen, setItemsOpen] = useState(false)
  const [itemsTitle, setItemsTitle] = useState<string>('')
  const [itemsForModal, setItemsForModal] = useState<CollectionRow['items']>([])
  const [inventoryPickerRows, setInventoryPickerRows] = useState<DtcInventoryPickerRow[]>([])

  const [paymentOpen, setPaymentOpen] = useState(false)
  const [paymentSaving, setPaymentSaving] = useState(false)
  const [paymentInvoice, setPaymentInvoice] = useState<CollectionRow | null>(null)
  const [paymentForm, setPaymentForm] = useState(emptyPaymentForm)
  const [removingPaymentId, setRemovingPaymentId] = useState<string | null>(null)

  function applyPreset(preset: Exclude<RangePreset, 'custom'>) {
    const end = new Date()
    let start: Date
    if (preset === 'all') {
      // Unused for query (periodDays=0), keep draft sane
      start = new Date(0)
    } else if (preset === 'today') {
      start = startOfDay(end)
    } else {
      const days = Number(preset)
      start = startOfDay(subDays(end, days))
    }
    const s = toDateInputValue(start)
    const e = toDateInputValue(end)
    setRangeStart(s)
    setRangeEnd(e)
    setCustomDraft({ start: s, end: e })
  }

  function openCustom() {
    setCustomDraft({ start: rangeStart, end: rangeEnd })
    setCustomOpen(true)
  }

  function saveCustom() {
    const bounds = localDateInputToRangeIso(customDraft.start, customDraft.end)
    if (!bounds) {
      toast.error('Pick a valid start and end date')
      return
    }
    setRangeStart(customDraft.start)
    setRangeEnd(customDraft.end)
    setRangePreset('custom')
    setCustomOpen(false)
  }

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const q = new URLSearchParams()
      if (rangePreset === 'all') {
        q.set('periodDays', '0')
      } else {
        const bounds = localDateInputToRangeIso(rangeStart, rangeEnd)
        if (bounds) {
          q.set('start', bounds.start)
          q.set('end', bounds.end)
        } else if (rangePreset !== 'today' && rangePreset !== 'custom') {
          q.set('periodDays', rangePreset)
        } else {
          // Today/custom with bad dates — still constrain to today rather than silently falling back to 30d
          const today = toDateInputValue(new Date())
          const fallback = localDateInputToRangeIso(today, today)
          if (fallback) {
            q.set('start', fallback.start)
            q.set('end', fallback.end)
          } else {
            q.set('periodDays', '1')
          }
        }
      }
      const res = await fetch(`/api/sf/b2b-payments?${q.toString()}`, {
        credentials: 'include',
        cache: 'no-store',
      })
      if (res.status === 401) {
        toast.error('Session expired. Sign in again.')
        return
      }
      if (!res.ok) throw new Error('Failed to load')
      const data = (await res.json()) as {
        invoices: CollectionRow[]
        kpis: B2bPaymentsKpis
      }
      setCollections(
        (data.invoices ?? []).map((inv) => ({
          ...inv,
          payments: Array.isArray(inv.payments) ? inv.payments : [],
        })),
      )
      setKpis(data.kpis)
    } catch {
      toast.error('Could not load B2B payments')
    } finally {
      setLoading(false)
    }
  }, [rangePreset, rangeStart, rangeEnd])

  useEffect(() => {
    void load()
  }, [load])

  const loadOutlets = useCallback(async () => {
    setOutletsLoading(true)
    try {
      const res = await fetch('/api/sf/outlets', { credentials: 'include' })
      if (res.status === 401) return
      if (!res.ok) throw new Error('Failed')
      const data = (await res.json()) as { outlets: OutletOption[] }
      const primary = Array.isArray(data.outlets) ? data.outlets : []
      if (primary.length > 0) {
        setOutlets(primary)
        return
      }

      const alt = await fetch('/api/sf/b2b-payments/outlets', { credentials: 'include' })
      if (!alt.ok) {
        setOutlets([])
        return
      }
      const altJson = (await alt.json()) as {
        outlets?: Array<{ outletName: string }>
      }
      const suggested =
        altJson.outlets
          ?.map((o, idx) => ({
            id: `b2b-${idx}-${o.outletName}`,
            name: String(o.outletName ?? '').trim(),
            isActive: true,
            region: null,
          }))
          .filter((o) => o.name.length > 0) ?? []
      setOutlets(suggested)
    } catch {
      setOutlets([])
    } finally {
      setOutletsLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadOutlets()
  }, [loadOutlets])

  useEffect(() => {
    if (!createOpen) return
    if (createOutletMode !== 'select') return
    if (outletsLoading) return
    if (outlets.length === 0) return
    if (form.outletName.trim()) return
    setForm((f) => ({ ...f, outletName: outlets[0]!.name }))
  }, [createOpen, createOutletMode, outletsLoading, outlets, form.outletName])

  useEffect(() => {
    if (!createOpen && !editOpen) return
    let cancelled = false
    void (async () => {
      try {
        const res = await fetch('/api/sf/inventory', { credentials: 'include', cache: 'no-store' })
        if (cancelled || !res.ok) return
        const j = (await res.json()) as { items?: unknown[] }
        const raw = Array.isArray(j.items) ? j.items : []
        if (!cancelled) {
          setInventoryPickerRows(normalizeDtcInventoryPickerRows(sfInventoryJsonToPickerRaw(raw)))
        }
      } catch {
        if (!cancelled) setInventoryPickerRows([])
      }
    })()
    return () => {
      cancelled = true
    }
  }, [createOpen, editOpen])

  const filtered = useMemo(() => {
    const raw = query.trim().toLowerCase()
    if (!raw) return collections
    const tokens = raw.split(/\s+/).filter(Boolean)
    return collections.filter((c) => {
      const haystack = [
        c.outletName,
        c.invoiceNumber,
        c.repName ?? '',
        c.notes ?? '',
        c.status,
        c.paymentMethod ?? '',
        String(c.amountGhs),
        String(c.paidGhs),
        String(c.balanceGhs),
      ]
        .join(' ')
        .toLowerCase()

      // All tokens must match somewhere (keyword search).
      return tokens.every((t) => haystack.includes(t))
    })
  }, [collections, query])

  const filteredTotals = useMemo(() => {
    let amount = 0
    let paid = 0
    let balance = 0
    for (const c of filtered) {
      amount += Number(c.amountGhs) || 0
      paid += Number(c.paidGhs) || 0
      balance += Number(c.balanceGhs) || 0
    }
    return { amount, paid, balance, count: filtered.length }
  }, [filtered])

  function openEdit(c: CollectionRow) {
    setEditId(c.id)
    setEditOutletMode(
      outlets.some((o) => o.name.trim() === c.outletName.trim()) ? 'select' : 'custom',
    )
    setEditForm({
      outletName: c.outletName,
      invoiceNumber: c.invoiceNumber,
      invoiceDate: isoToDateInput(c.invoiceAt),
      amountGhs: String(c.amountGhs),
      discountGhs: c.discountGhs ? String(c.discountGhs) : '',
      paidGhs: String(c.paidGhs),
      paidDate: isoToDateInput(c.paidAt),
      paymentMethod: (c.paymentMethod ?? 'momo') as any,
      dueDate: isoToDateInput(c.dueAt),
      repName: c.repName ?? '',
      notes: c.notes ?? '',
      items:
        c.items && c.items.length > 0
          ? c.items.map((it) => {
              const idFromOrder = String(it.inventoryItemId ?? '').trim()
              const pickFromStored =
                idFromOrder && /^[a-f\d]{24}$/i.test(idFromOrder) ? idFromOrder : undefined
              const skuUp = String(it.sku ?? '').trim().toUpperCase()
              const row = skuUp
                ? inventoryPickerRows.find((r) => r.sku.toUpperCase() === skuUp)
                : undefined
              return {
                pick: pickFromStored ?? row?.id ?? INV_PICK_CUSTOM,
                sku: it.sku ?? '',
                name: it.name ?? '',
                qty: String(it.qty ?? 1),
                unitPrice: String(it.unitPriceGhs ?? ''),
                discountGhs: it.discountGhs && it.discountGhs > 0 ? String(it.discountGhs) : '',
                ...(idFromOrder && /^[a-f\d]{24}$/i.test(idFromOrder)
                  ? { inventoryItemId: idFromOrder }
                  : {}),
              }
            })
          : [],
    })
    setEditOpen(true)
  }

  function openItems(c: CollectionRow) {
    setItemsTitle(`${c.outletName} · ${c.invoiceNumber}`)
    setItemsForModal(c.items ?? [])
    setItemsOpen(true)
  }

  async function submitCreate(e: React.FormEvent) {
    e.preventDefault()
    const outletName = form.outletName.trim()
    const invoiceNumber = form.invoiceNumber.trim()
    if (!outletName || !invoiceNumber) {
      toast.error('Outlet and invoice are required')
      return
    }
    if (form.items.some((it) => draftLineDiscountInvalid(it))) {
      toast.error('Enter a valid discount on each line')
      return
    }
    const lineTotals = invoiceDraftTotals(form.items)
    const amountGhs = lineTotals.lines > 0 ? lineTotals.gross : Number(form.amountGhs)
    const discountGhs =
      lineTotals.lines > 0
        ? lineTotals.discount
        : form.discountGhs.trim() === ''
          ? 0
          : Number(form.discountGhs)
    const paidGhs = form.paidGhs.trim() === '' ? 0 : Number(form.paidGhs)
    if (
      !Number.isFinite(amountGhs) ||
      amountGhs < 0 ||
      !Number.isFinite(discountGhs) ||
      discountGhs < 0 ||
      !Number.isFinite(paidGhs) ||
      paidGhs < 0
    ) {
      toast.error('Enter valid numbers for amount and paid')
      return
    }
    const invoiceAt = form.invoiceDate.trim() ? dateToIsoNoon(form.invoiceDate) : undefined
    const dueAt = form.dueDate.trim() ? dateToIsoNoon(form.dueDate) : invoiceAt
    const paidAt = form.paidDate.trim() ? dateToIsoNoon(form.paidDate) : undefined
    const items = invoiceItemsFromDraft(form.items)
    setCreating(true)
    try {
      const res = await fetch('/api/sf/b2b-payments', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          outletName,
          invoiceNumber,
          invoiceAt,
          amountGhs,
          discountGhs: discountGhs > 0 ? discountGhs : undefined,
          paidGhs,
          paidAt,
          paymentMethod: form.paymentMethod,
          items,
          dueAt,
          repName: form.repName.trim() || undefined,
          notes: form.notes.trim() || undefined,
        }),
      })
      if (res.status === 401) {
        toast.error('Session expired. Sign in again.')
        return
      }
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(data.error ?? 'Create failed')
      }
      toast.success('Invoice saved')
      setCreateOpen(false)
      setForm(emptyForm())
      void load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not save invoice')
    } finally {
      setCreating(false)
    }
  }

  async function submitEdit(e: React.FormEvent) {
    e.preventDefault()
    if (!editId) return
    const outletName = editForm.outletName.trim()
    const invoiceNumber = editForm.invoiceNumber.trim()
    if (!outletName || !invoiceNumber) {
      toast.error('Outlet and invoice are required')
      return
    }
    if (editForm.items.some((it) => draftLineDiscountInvalid(it))) {
      toast.error('Enter a valid discount on each line')
      return
    }
    const lineTotals = invoiceDraftTotals(editForm.items)
    const amountGhs = lineTotals.lines > 0 ? lineTotals.gross : Number(editForm.amountGhs)
    const discountGhs =
      lineTotals.lines > 0
        ? lineTotals.discount
        : editForm.discountGhs.trim() === ''
          ? 0
          : Number(editForm.discountGhs)
    const paidGhs = editForm.paidGhs.trim() === '' ? 0 : Number(editForm.paidGhs)
    if (
      !Number.isFinite(amountGhs) ||
      amountGhs < 0 ||
      !Number.isFinite(discountGhs) ||
      discountGhs < 0 ||
      !Number.isFinite(paidGhs) ||
      paidGhs < 0
    ) {
      toast.error('Enter valid numbers for amount and paid')
      return
    }
    const invoiceAt = editForm.invoiceDate.trim() ? dateToIsoNoon(editForm.invoiceDate) : null
    const dueAt = editForm.dueDate.trim() ? dateToIsoNoon(editForm.dueDate) : null
    const paidAt = editForm.paidDate.trim() ? dateToIsoNoon(editForm.paidDate) : null
    const items = invoiceItemsFromDraft(editForm.items)
    setEditing(true)
    try {
      const res = await fetch(`/api/sf/b2b-payments/${editId}`, {
        method: 'PATCH',
        credentials: 'include',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          outletName,
          invoiceNumber,
          invoiceAt,
          amountGhs,
          discountGhs: discountGhs > 0 ? discountGhs : null,
          paidGhs,
          paidAt,
          paymentMethod: editForm.paymentMethod,
          items,
          dueAt,
          repName: editForm.repName.trim() === '' ? null : editForm.repName.trim(),
          notes: editForm.notes.trim() === '' ? null : editForm.notes.trim(),
        }),
      })
      if (res.status === 401) {
        toast.error('Session expired. Sign in again.')
        return
      }
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(data.error ?? 'Update failed')
      }
      toast.success('Updated')
      setEditOpen(false)
      setEditId(null)
      void load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not update')
    } finally {
      setEditing(false)
    }
  }

  async function remove(id: string) {
    if (!window.confirm('Delete this collection record?')) return
    try {
      const res = await fetch(`/api/sf/b2b-payments/${id}`, {
        method: 'DELETE',
        credentials: 'include',
        cache: 'no-store',
      })
      if (res.status === 401) {
        toast.error('Session expired. Sign in again.')
        return
      }
      if (!res.ok) throw new Error('Delete failed')
      toast.success('Removed')
      void load()
    } catch {
      toast.error('Could not delete')
    }
  }

  function openPayments(c: CollectionRow) {
    setPaymentInvoice(c)
    setPaymentForm({
      ...emptyPaymentForm(),
      amountGhs: c.balanceGhs > 0 ? String(c.balanceGhs) : '',
      paymentMethod: (c.paymentMethod ?? 'momo') as 'momo' | 'cash' | 'bank_transfer' | 'cheque',
    })
    setPaymentOpen(true)
  }

  function applyInvoiceUpdate(invoice: CollectionRow) {
    const normalized = {
      ...invoice,
      payments: Array.isArray(invoice.payments) ? invoice.payments : [],
    }
    setCollections((rows) => rows.map((r) => (r.id === normalized.id ? normalized : r)))
    setPaymentInvoice(normalized)
  }

  async function submitPayment(e: React.FormEvent) {
    e.preventDefault()
    if (!paymentInvoice) return
    const amountGhs = Number(paymentForm.amountGhs)
    if (!Number.isFinite(amountGhs) || amountGhs <= 0) {
      toast.error('Enter a payment amount greater than 0')
      return
    }
    const paidAt = paymentForm.paidDate.trim()
      ? dateToIsoNoon(paymentForm.paidDate)
      : new Date().toISOString()
    setPaymentSaving(true)
    try {
      const res = await fetch(`/api/sf/b2b-payments/${paymentInvoice.id}/payments`, {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amountGhs,
          paidAt,
          paymentMethod: paymentForm.paymentMethod,
          note: paymentForm.note.trim() || undefined,
        }),
      })
      if (res.status === 401) {
        toast.error('Session expired. Sign in again.')
        return
      }
      const data = (await res.json().catch(() => ({}))) as {
        error?: string
        invoice?: CollectionRow
      }
      if (!res.ok) throw new Error(data.error ?? 'Could not record payment')
      if (data.invoice) applyInvoiceUpdate(data.invoice)
      toast.success('Payment recorded')
      setPaymentForm(emptyPaymentForm())
      void load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not record payment')
    } finally {
      setPaymentSaving(false)
    }
  }

  async function removePayment(paymentId: string) {
    if (!paymentInvoice) return
    if (!window.confirm('Remove this payment from the invoice history?')) return
    setRemovingPaymentId(paymentId)
    try {
      const res = await fetch(
        `/api/sf/b2b-payments/${paymentInvoice.id}/payments/${paymentId}`,
        {
          method: 'DELETE',
          credentials: 'include',
          cache: 'no-store',
        },
      )
      if (res.status === 401) {
        toast.error('Session expired. Sign in again.')
        return
      }
      const data = (await res.json().catch(() => ({}))) as {
        error?: string
        invoice?: CollectionRow
      }
      if (!res.ok) throw new Error(data.error ?? 'Could not remove payment')
      if (data.invoice) applyInvoiceUpdate(data.invoice)
      toast.success('Payment removed')
      void load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not remove payment')
    } finally {
      setRemovingPaymentId(null)
    }
  }

  function exportCsv() {
    if (collections.length === 0) {
      toast.message('Nothing to export')
      return
    }
    const header = [
      'outlet',
      'invoice',
      'invoiceDate',
      'paidDate',
      'paymentMethod',
      'amount',
      'paid',
      'balance',
      'due',
      'rep',
      'status',
      'items',
    ]
    const esc = (s: string) => `"${s.replace(/"/g, '""')}"`
    const lines = [
      header.join(','),
      ...collections.map((c) =>
        [
          esc(c.outletName),
          esc(c.invoiceNumber),
          c.invoiceAt ?? '',
          c.paidAt ?? '',
          c.paymentMethod ?? '',
          c.amountGhs,
          c.paidGhs,
          c.balanceGhs,
          c.dueAt ?? '',
          c.repName ? esc(c.repName) : '',
          c.status,
          esc(
            (c.items ?? [])
              .map((it) => `${it.name} x${it.qty} @${it.unitPriceGhs}`)
              .join(' | '),
          ),
        ].join(','),
      ),
    ]
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `b2b-invoices-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(url)
    toast.success('Download started')
  }

  async function handleImportExcel(file: File) {
    setImporting(true)
    try {
      const buf = await file.arrayBuffer()
      const wb = XLSX.read(buf, { type: 'array' })
      const sheet = wb.Sheets['Invoices'] ?? wb.Sheets[wb.SheetNames[0] ?? '']
      if (!sheet) {
        toast.error('No sheets found in this file')
        return
      }
      const json = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' })
      if (!Array.isArray(json) || json.length === 0) {
        toast.error('No rows found in the sheet')
        return
      }

      const parseMoney = (v: unknown): number | undefined => {
        const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, '').trim())
        if (!Number.isFinite(n)) return undefined
        return n
      }

      const parseDateIso = (v: unknown): string | undefined => {
        const s = String(v ?? '').trim()
        if (!s) return undefined
        const d = new Date(s)
        if (Number.isNaN(d.getTime())) return undefined
        return d.toISOString()
      }

      const normalizeMethod = (v: unknown): CollectionRow['paymentMethod'] => {
        const s = String(v ?? '').trim().toLowerCase()
        if (s === 'momo' || s === 'mobile money' || s === 'mobile_money') return 'momo'
        if (s === 'cash') return 'cash'
        if (s === 'bank transfer' || s === 'bank_transfer' || s === 'transfer') return 'bank_transfer'
        if (s === 'cheque' || s === 'check') return 'cheque'
        return null
      }

      const rows = json
        .map((r) => {
          const outletName = String(r.outletName ?? r.outlet ?? r.Outlet ?? '').trim()
          const invoiceNumber = String(r.invoiceNumber ?? r.invoice ?? r.Invoice ?? '').trim()
          if (!outletName || !invoiceNumber) return null

          const amountGhs = parseMoney(r.amountGhs ?? r.amount ?? r.Amount)
          if (amountGhs === undefined) return null

          const discountGhs = parseMoney(r.discountGhs ?? r.discount ?? r.Discount)
          const paidGhs = parseMoney(r.paidGhs ?? r.paid ?? r.Paid)
          const invoiceAt = parseDateIso(r.invoiceAt ?? r.invoiceDate ?? r.InvoiceDate)
          const dueAt = parseDateIso(r.dueAt ?? r.due ?? r.Due)
          const paymentMethod = normalizeMethod(r.paymentMethod ?? r.payment ?? r.Payment)
          const repName = String(r.repName ?? r.rep ?? r.Rep ?? '').trim()
          const notes = String(r.notes ?? r.Notes ?? '').trim()

          return {
            outletName,
            invoiceNumber,
            invoiceAt,
            amountGhs,
            discountGhs,
            paidGhs,
            paymentMethod: paymentMethod ?? undefined,
            dueAt,
            repName: repName || undefined,
            notes: notes || undefined,
          }
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x))

      if (rows.length === 0) {
        toast.error('No valid invoice rows found (need outletName, invoiceNumber, amountGhs)')
        return
      }

      const res = await fetch('/api/sf/b2b-payments/import', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rows }),
      })
      if (res.status === 401) {
        toast.error('Session expired. Sign in again.')
        return
      }
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(err.error ?? 'Import failed')
      }

      toast.success(`Imported ${rows.length.toLocaleString()} rows`)
      void load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Import failed')
    } finally {
      setImporting(false)
    }
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-col overflow-x-hidden">
      <SfPageHeader
        title="B2B Payments"
        description="Invoice ledger for B2B receivables. Track amount, paid, balance, due dates, and rep attribution."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-2">
              <Label htmlFor="b2b-period" className="sr-only">
                KPI period
              </Label>
              <Select
                value={rangePreset}
                onValueChange={(v) => {
                  const p = v as RangePreset
                  if (p === 'custom') {
                    openCustom()
                    return
                  }
                  setRangePreset(p)
                  applyPreset(p)
                }}
              >
                <SelectTrigger id="b2b-period" className="h-9 w-[160px]">
                  <SelectValue placeholder="Period" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All time</SelectItem>
                  <SelectItem value="today">Today</SelectItem>
                  {PERIOD_OPTIONS.filter((d) => d > 0).map((d) => (
                    <SelectItem key={d} value={String(d)}>
                      Last {d} days
                    </SelectItem>
                  ))}
                  <SelectItem value="custom">Custom…</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              disabled={loading || collections.length === 0}
              onClick={exportCsv}
            >
              <Download className="h-4 w-4" />
              Export CSV
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              type="button"
              disabled={importing || loading}
              onClick={() => document.getElementById('b2b-import')?.click()}
            >
              <Download className="h-4 w-4" />
              Import Excel
            </Button>
            <input
              id="b2b-import"
              type="file"
              accept=".xlsx,.xls"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                if (f) void handleImportExcel(f)
              }}
            />
            <Dialog
              open={createOpen}
              onOpenChange={(open) => {
                setCreateOpen(open)
                if (!open) setCreateOutletMode('select')
              }}
            >
              <DialogTrigger asChild>
                <Button size="sm" className="gap-1.5">
                  <Plus className="h-4 w-4" />
                  Add invoice
                </Button>
              </DialogTrigger>
              <DialogContent className="max-h-[min(92vh,52rem)] overflow-y-auto sm:max-w-4xl">
                <form onSubmit={submitCreate}>
                  <DialogHeader>
                    <DialogTitle>Add B2B invoice</DialogTitle>
                    <DialogDescription>
                      Create an invoice row with amount, paid, balance, due date, and rep.
                    </DialogDescription>
                  </DialogHeader>
                  <div className="grid gap-4 py-4">
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="space-y-2">
                        <Label htmlFor="b2b-invoice-date">Invoice date</Label>
                        <Input
                          id="b2b-invoice-date"
                          type="date"
                          value={form.invoiceDate}
                          onChange={(e) =>
                            setForm((f) => ({
                              ...f,
                              invoiceDate: e.target.value,
                              dueDate: f.dueDate.trim() ? f.dueDate : e.target.value,
                            }))
                          }
                        />
                      </div>
                      <div className="space-y-2">
                        <Label>Payment method</Label>
                        <Select
                          value={form.paymentMethod}
                          onValueChange={(v) =>
                            setForm((f) => ({
                              ...f,
                              paymentMethod: v as any,
                            }))
                          }
                        >
                          <SelectTrigger className="w-full">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="momo">Mobile money</SelectItem>
                            <SelectItem value="cash">Cash</SelectItem>
                            <SelectItem value="bank_transfer">Bank transfer</SelectItem>
                            <SelectItem value="cheque">Cheque</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="b2b-outlet">Outlet</Label>
                      {createOutletMode === 'custom' ? (
                        <Input
                          id="b2b-outlet"
                          value={form.outletName}
                          onChange={(e) => setForm((f) => ({ ...f, outletName: e.target.value }))}
                          placeholder="Customer / store name"
                          required
                        />
                      ) : (
                        <Select
                          value={
                            outlets.some((o) => o.name === form.outletName)
                              ? form.outletName
                              : undefined
                          }
                          onValueChange={(v) => {
                            if (v === B2B_OUTLET_CUSTOM) {
                              setCreateOutletMode('custom')
                              setForm((f) => ({ ...f, outletName: '' }))
                              return
                            }
                            setForm((f) => ({ ...f, outletName: v }))
                          }}
                        >
                          <SelectTrigger id="b2b-outlet">
                            <SelectValue
                              placeholder={outletsLoading ? 'Loading outlets…' : 'Select outlet'}
                            />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={B2B_OUTLET_CUSTOM}>Other (type name)…</SelectItem>
                            {outlets.map((o) => (
                              <SelectItem key={o.id} value={o.name}>
                                {o.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                      {outlets.length === 0 && !outletsLoading && createOutletMode === 'select' ? (
                        <p className="text-xs text-muted-foreground">
                          No outlets in the registry yet. Choose “Other” or add outlets under Sales
                          Force.
                        </p>
                      ) : null}
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="b2b-invoice">Invoice</Label>
                      <Input
                        id="b2b-invoice"
                        value={form.invoiceNumber}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, invoiceNumber: e.target.value }))
                        }
                        placeholder="INV-000123"
                        required
                      />
                    </div>
                    {(() => {
                      const totals = invoiceDraftTotals(form.items)
                      const fromLines = totals.lines > 0
                      return (
                        <div className="space-y-2">
                          <div className="grid gap-4 sm:grid-cols-2">
                            <div className="space-y-2">
                              <Label htmlFor="b2b-amt">Amount (GHS)</Label>
                              <Input
                                id="b2b-amt"
                                inputMode="decimal"
                                value={fromLines ? String(totals.gross) : form.amountGhs}
                                onChange={(e) =>
                                  setForm((f) => ({ ...f, amountGhs: e.target.value }))
                                }
                                placeholder="0.00"
                                required
                                readOnly={fromLines}
                              />
                            </div>
                            <div className="space-y-2">
                              <Label htmlFor="b2b-discount">Discount (GHS)</Label>
                              <Input
                                id="b2b-discount"
                                inputMode="decimal"
                                value={fromLines ? String(totals.discount) : form.discountGhs}
                                onChange={(e) =>
                                  setForm((f) => ({ ...f, discountGhs: e.target.value }))
                                }
                                placeholder="0.00"
                                readOnly={fromLines}
                              />
                            </div>
                          </div>
                          {fromLines ? (
                            <p className="text-xs text-muted-foreground">
                              From the products below. Invoice total {formatGhs(totals.net)}.
                            </p>
                          ) : null}
                        </div>
                      )
                    })()}
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="space-y-2">
                        <Label htmlFor="b2b-paid">Paid (GHS)</Label>
                        <Input
                          id="b2b-paid"
                          inputMode="decimal"
                          value={form.paidGhs}
                          onChange={(e) => setForm((f) => ({ ...f, paidGhs: e.target.value }))}
                          placeholder="0.00"
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="b2b-paid-date">Paid date</Label>
                        <Input
                          id="b2b-paid-date"
                          type="date"
                          value={form.paidDate}
                          onChange={(e) => setForm((f) => ({ ...f, paidDate: e.target.value }))}
                        />
                      </div>
                    </div>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="space-y-2">
                        <Label htmlFor="b2b-due">Due</Label>
                        <Input
                          id="b2b-due"
                          type="date"
                          value={form.dueDate}
                          onChange={(e) => setForm((f) => ({ ...f, dueDate: e.target.value }))}
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="b2b-rep">Rep</Label>
                        <Input
                          id="b2b-rep"
                          value={form.repName}
                          onChange={(e) => setForm((f) => ({ ...f, repName: e.target.value }))}
                          placeholder="Owner / collector"
                        />
                      </div>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="b2b-note">Notes</Label>
                      <Textarea
                        id="b2b-note"
                        value={form.notes}
                        onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                        placeholder="Context, payment method, disputes…"
                        rows={3}
                        className="resize-y"
                      />
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-3">
                        <Label>Order items (optional)</Label>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            setForm((f) => ({
                              ...f,
                              items: [...f.items, emptyDraftItem()],
                            }))
                          }
                        >
                          Add item
                        </Button>
                      </div>
                      <div className="space-y-3">
                        {form.items.map((it, idx) => (
                          <DtcOrderLineItemFields
                            key={idx}
                            idx={idx}
                            item={it}
                            catalog={inventoryPickerRows}
                            idPrefix="b2b-create"
                            pickerCopy={B2B_LINE_PICKER_COPY}
                            onPickChange={(i, value) =>
                              setForm((f) => ({
                                ...f,
                                items: f.items.map((row, j) =>
                                  j === i ? applyInventoryPick(row, value, inventoryPickerRows) : row,
                                ),
                              }))
                            }
                            onItemPatch={(i, patch) =>
                              setForm((f) => ({
                                ...f,
                                items: f.items.map((row, j) => (j === i ? { ...row, ...patch } : row)),
                              }))
                            }
                            onRemove={(i) =>
                              setForm((f) => ({
                                ...f,
                                items: f.items.filter((_, j) => j !== i),
                              }))
                            }
                            disableRemove={false}
                            showLineDiscount
                          />
                        ))}
                      </div>
                      {(() => {
                        const totals = invoiceDraftTotals(form.items)
                        if (totals.lines === 0) return null
                        return (
                          <div className="ml-auto flex w-full max-w-xs flex-col gap-1 text-sm">
                            <div className="flex items-center justify-between gap-3">
                              <span className="text-muted-foreground">Subtotal</span>
                              <span className="tabular-nums">{formatGhs(totals.gross)}</span>
                            </div>
                            <div className="flex items-center justify-between gap-3">
                              <span className="text-muted-foreground">Discount</span>
                              <span className="tabular-nums text-rose-600 dark:text-rose-400">
                                {totals.discount > 0 ? `−${formatGhs(totals.discount)}` : formatGhs(0)}
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-1 font-medium">
                              <span>Invoice total</span>
                              <span className="tabular-nums">{formatGhs(totals.net)}</span>
                            </div>
                          </div>
                        )
                      })()}
                      <p className="text-xs text-muted-foreground">
                        Pick from retail / wholesale stock to reduce on-hand when the invoice is saved. Manual
                        lines do not move inventory. Items also show via the eye icon in the table.
                      </p>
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
                          Saving
                        </>
                      ) : (
                        'Save invoice'
                      )}
                    </Button>
                  </DialogFooter>
                </form>
              </DialogContent>
            </Dialog>
          </div>
        }
      />

      <div className="flex-1 min-w-0 space-y-6 overflow-x-hidden p-4 sm:p-6">
        {kpis ? (
          <div className="space-y-2">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Card className="p-4">
                <p className="text-xs font-medium uppercase text-muted-foreground">Invoiced</p>
                <p className="mt-1 text-xl font-bold tabular-nums sm:text-2xl">
                  {formatGhs(kpis.invoicedGhs)}
                </p>
                <p className="text-xs text-muted-foreground">
                  {rangePreset === 'all'
                    ? 'Total invoice amount'
                    : 'Invoices dated in this period'}
                </p>
              </Card>
              <Card className="p-4">
                <p className="text-xs font-medium uppercase text-muted-foreground">Paid</p>
                <p className="mt-1 text-xl font-bold tabular-nums sm:text-2xl">
                  {formatGhs(kpis.paidGhs)}
                </p>
                <p className="text-xs text-muted-foreground">
                  {rangePreset === 'all'
                    ? 'Sum of paid across invoices'
                    : 'Payments received in this period'}
                </p>
              </Card>
              <Card className="p-4">
                <p className="text-xs font-medium uppercase text-muted-foreground">Outstanding</p>
                <p className="mt-1 text-xl font-bold tabular-nums sm:text-2xl">
                  {formatGhs(kpis.outstandingGhs)}
                </p>
                <p className="text-xs text-muted-foreground">
                  {rangePreset === 'all'
                    ? 'Balance across invoices'
                    : 'Open balance on listed invoices'}
                </p>
              </Card>
              <Card className="p-4">
                <p className="text-xs font-medium uppercase text-muted-foreground">
                  Collection rate
                </p>
                <p className="mt-1 text-xl font-bold tabular-nums sm:text-2xl">
                  {kpis.collectionRatePct != null
                    ? `${kpis.collectionRatePct.toLocaleString('en-GH', {
                        minimumFractionDigits: 0,
                        maximumFractionDigits: 1,
                      })}%`
                    : '—'}
                </p>
                <p className="text-xs text-muted-foreground">
                  {rangePreset === 'all'
                    ? 'Paid ÷ invoiced'
                    : 'Paid in period ÷ invoiced in period'}
                </p>
              </Card>
            </div>
            <p className="text-xs text-muted-foreground">
              Showing {kpis.totalInvoices.toLocaleString()}{' '}
              {kpis.totalInvoices === 1 ? 'invoice' : 'invoices'}
              {rangePreset === 'all'
                ? ' (all time)'
                : rangePreset === 'today'
                  ? ' with invoice or payment activity today'
                  : rangePreset === 'custom'
                    ? ' with invoice or payment activity in the selected range'
                    : ` with invoice or payment activity in the last ${rangePreset} days`}
              .
              {rangePreset !== 'all'
                ? ' Switch the period to All time to match lifetime invoiced totals.'
                : null}
            </p>
          </div>
        ) : null}

        <div className="max-w-md space-y-2">
          <Label htmlFor="b2b-search" className="text-muted-foreground">
            Search
          </Label>
          <Input
            id="b2b-search"
            placeholder="Keywords (e.g. melcom overdue momo)…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query.trim() ? (
            <p className="text-xs text-muted-foreground">
              {filteredTotals.count.toLocaleString()} invoices · Invoiced {formatGhs(filteredTotals.amount)} · Paid{' '}
              {formatGhs(filteredTotals.paid)} · Balance {formatGhs(filteredTotals.balance)}
            </p>
          ) : null}
        </div>

        <Card className="p-0 overflow-hidden">
          {loading ? (
            <div className="flex justify-center py-16">
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            </div>
          ) : collections.length === 0 ? (
            <Empty className="border-0 py-16">
              <EmptyHeader>
                <EmptyTitle>
                  {rangePreset === 'all' ? 'No invoices yet' : 'No activity in this period'}
                </EmptyTitle>
                <EmptyDescription>
                  {rangePreset === 'all' ? (
                    <>
                      Add invoices here to track receivables. Rows are stored in MongoDB{' '}
                      <code className="rounded bg-muted px-1 py-0.5 text-xs">
                        sf_b2b_invoices
                      </code>
                      .
                    </>
                  ) : (
                    <>
                      No invoices dated in this range, and no payments received in this range.
                      Try All time or a wider period.
                    </>
                  )}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <div className="max-w-full overflow-x-auto">
              <Table className="min-w-[980px] w-full">
                <TableHeader>
                  <TableRow>
                    <TableHead>Outlet</TableHead>
                    <TableHead>Invoice</TableHead>
                    <TableHead className="hidden lg:table-cell">Invoice date</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                    <TableHead className="hidden md:table-cell text-right">Discount</TableHead>
                    <TableHead className="text-right">Paid</TableHead>
                    <TableHead className="hidden lg:table-cell">Paid date</TableHead>
                    <TableHead className="text-right">Balance</TableHead>
                    <TableHead className="hidden lg:table-cell text-right">Due</TableHead>
                    <TableHead className="hidden lg:table-cell">Payment</TableHead>
                    <TableHead className="hidden lg:table-cell">Rep</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="hidden md:table-cell text-right">Items</TableHead>
                    <TableHead className="w-[120px] text-right" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filtered.map((c) => (
                    <TableRow key={c.id}>
                      <TableCell className="font-medium">{c.outletName}</TableCell>
                      <TableCell className="font-mono text-xs font-medium">{c.invoiceNumber}</TableCell>
                      <TableCell className="hidden lg:table-cell text-muted-foreground">
                        {c.invoiceAt ? format(new Date(c.invoiceAt), 'd MMM yyyy') : '—'}
                      </TableCell>
                      <TableCell className="text-right font-medium tabular-nums">
                        {formatGhs(c.amountGhs)}
                      </TableCell>
                      <TableCell className="hidden md:table-cell text-right tabular-nums text-muted-foreground">
                        {c.discountGhs ? `−${formatGhs(c.discountGhs)}` : '—'}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{formatGhs(c.paidGhs)}</TableCell>
                      <TableCell className="hidden lg:table-cell text-muted-foreground">
                        {c.paidAt ? (
                          <div className="leading-tight">
                            <div>{format(new Date(c.paidAt), 'd MMM yyyy')}</div>
                            {(c.payments?.length ?? 0) > 1 ? (
                              <div className="text-[11px] text-muted-foreground/80">
                                {c.payments.length} payments
                              </div>
                            ) : null}
                          </div>
                        ) : (
                          '—'
                        )}
                      </TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">
                        {formatGhs(c.balanceGhs)}
                      </TableCell>
                      <TableCell className="hidden lg:table-cell text-right text-sm text-muted-foreground tabular-nums">
                        {c.dueAt ? format(new Date(c.dueAt), 'd MMM yyyy') : '—'}
                      </TableCell>
                      <TableCell className="hidden lg:table-cell">
                        {c.paymentMethod ? (
                          <span className="text-xs text-muted-foreground">
                            {c.paymentMethod.replace(/_/g, ' ')}
                          </span>
                        ) : (
                          '—'
                        )}
                      </TableCell>
                      <TableCell className="hidden lg:table-cell text-muted-foreground">
                        {c.repName ?? '—'}
                      </TableCell>
                      <TableCell>
                        {c.status === 'paid' ? (
                          <span className="text-emerald-600">Paid</span>
                        ) : c.status === 'overdue' ? (
                          <span className="text-destructive">Overdue</span>
                        ) : (
                          <span className="text-muted-foreground">Open</span>
                        )}
                      </TableCell>
                      <TableCell className="hidden md:table-cell text-right tabular-nums text-muted-foreground">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8"
                          onClick={() => openItems(c)}
                          aria-label="View items"
                          title={c.items?.length ? 'View items' : 'No items saved yet'}
                        >
                          <Eye className={c.items?.length ? 'h-4 w-4' : 'h-4 w-4 opacity-40'} />
                        </Button>
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-0.5">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8"
                            onClick={() => openPayments(c)}
                            aria-label="Record payment"
                            title="Record payment / view history"
                          >
                            <Banknote className="h-4 w-4" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8"
                            onClick={() => openEdit(c)}
                            aria-label="Edit invoice"
                          >
                            <Pencil className="h-4 w-4" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-destructive hover:text-destructive"
                            onClick={() => void remove(c.id)}
                            aria-label="Delete invoice"
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </Card>

        {!loading && collections.length > 0 && filtered.length === 0 ? (
          <p className="text-center text-sm text-muted-foreground">
            No rows match your search.
          </p>
        ) : null}
      </div>

      <Dialog
        open={editOpen}
        onOpenChange={(open) => {
          setEditOpen(open)
          if (!open) setEditOutletMode('select')
        }}
      >
        <DialogContent className="max-h-[min(92vh,52rem)] overflow-y-auto sm:max-w-4xl">
          <form onSubmit={submitEdit}>
            <DialogHeader>
              <DialogTitle>Edit invoice</DialogTitle>
              <DialogDescription>Update amount, paid, due date, or attribution.</DialogDescription>
            </DialogHeader>
            <div className="grid gap-4 py-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="edit-b2b-invoice-date">Invoice date</Label>
                  <Input
                    id="edit-b2b-invoice-date"
                    type="date"
                    value={editForm.invoiceDate}
                    onChange={(e) =>
                      setEditForm((f) => ({
                        ...f,
                        invoiceDate: e.target.value,
                      }))
                    }
                  />
                </div>
                <div className="space-y-2">
                  <Label>Payment method</Label>
                  <Select
                    value={editForm.paymentMethod}
                    onValueChange={(v) =>
                      setEditForm((f) => ({
                        ...f,
                        paymentMethod: v as any,
                      }))
                    }
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="momo">Mobile money</SelectItem>
                      <SelectItem value="cash">Cash</SelectItem>
                      <SelectItem value="bank_transfer">Bank transfer</SelectItem>
                      <SelectItem value="cheque">Cheque</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="edit-b2b-outlet">Outlet</Label>
                {editOutletMode === 'custom' ? (
                  <Input
                    id="edit-b2b-outlet"
                    value={editForm.outletName}
                    onChange={(e) => setEditForm((f) => ({ ...f, outletName: e.target.value }))}
                    required
                  />
                ) : (
                  <Select
                    value={
                      outlets.some((o) => o.name === editForm.outletName)
                        ? editForm.outletName
                        : undefined
                    }
                    onValueChange={(v) => {
                      if (v === B2B_OUTLET_CUSTOM) {
                        setEditOutletMode('custom')
                        setEditForm((f) => ({ ...f, outletName: '' }))
                        return
                      }
                      setEditForm((f) => ({ ...f, outletName: v }))
                    }}
                  >
                    <SelectTrigger id="edit-b2b-outlet">
                      <SelectValue
                        placeholder={outletsLoading ? 'Loading outlets…' : 'Select outlet'}
                      />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={B2B_OUTLET_CUSTOM}>Other (type name)…</SelectItem>
                      {outlets.map((o) => (
                        <SelectItem key={o.id} value={o.name}>
                          {o.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="edit-b2b-invoice">Invoice</Label>
                <Input
                  id="edit-b2b-invoice"
                  value={editForm.invoiceNumber}
                  onChange={(e) =>
                    setEditForm((f) => ({ ...f, invoiceNumber: e.target.value }))
                  }
                  required
                />
              </div>
              {(() => {
                const totals = invoiceDraftTotals(editForm.items)
                const fromLines = totals.lines > 0
                return (
                  <div className="space-y-2">
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="space-y-2">
                        <Label htmlFor="edit-b2b-amt">Amount (GHS)</Label>
                        <Input
                          id="edit-b2b-amt"
                          inputMode="decimal"
                          value={fromLines ? String(totals.gross) : editForm.amountGhs}
                          onChange={(e) =>
                            setEditForm((f) => ({ ...f, amountGhs: e.target.value }))
                          }
                          readOnly={fromLines}
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="edit-b2b-discount">Discount (GHS)</Label>
                        <Input
                          id="edit-b2b-discount"
                          inputMode="decimal"
                          value={fromLines ? String(totals.discount) : editForm.discountGhs}
                          onChange={(e) =>
                            setEditForm((f) => ({ ...f, discountGhs: e.target.value }))
                          }
                          placeholder="0.00"
                          readOnly={fromLines}
                        />
                      </div>
                    </div>
                    {fromLines ? (
                      <p className="text-xs text-muted-foreground">
                        From the products below. Invoice total {formatGhs(totals.net)}.
                      </p>
                    ) : null}
                  </div>
                )
              })()}
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="edit-b2b-paid">Paid (GHS)</Label>
                  <Input
                    id="edit-b2b-paid"
                    inputMode="decimal"
                    value={editForm.paidGhs}
                    onChange={(e) =>
                      setEditForm((f) => ({ ...f, paidGhs: e.target.value }))
                    }
                    placeholder="0.00"
                  />
                  <p className="text-xs text-muted-foreground">
                    For partials by month, use the banknote icon. Editing this total replaces installment history when multiple payments exist.
                  </p>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-b2b-paid-date">Paid date</Label>
                  <Input
                    id="edit-b2b-paid-date"
                    type="date"
                    value={editForm.paidDate}
                    onChange={(e) =>
                      setEditForm((f) => ({ ...f, paidDate: e.target.value }))
                    }
                    placeholder="Clear to remove"
                  />
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="edit-b2b-due">Due</Label>
                  <Input
                    id="edit-b2b-due"
                    type="date"
                    value={editForm.dueDate}
                    onChange={(e) => setEditForm((f) => ({ ...f, dueDate: e.target.value }))}
                    placeholder="Clear to remove"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-b2b-rep">Rep</Label>
                  <Input
                    id="edit-b2b-rep"
                    value={editForm.repName}
                    onChange={(e) => setEditForm((f) => ({ ...f, repName: e.target.value }))}
                    placeholder="Clear to remove"
                  />
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="edit-b2b-note">Notes</Label>
                <Textarea
                  id="edit-b2b-note"
                  value={editForm.notes}
                  onChange={(e) => setEditForm((f) => ({ ...f, notes: e.target.value }))}
                  rows={3}
                  className="resize-y"
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <Label>Order items (optional)</Label>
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
                <div className="space-y-3">
                  {editForm.items.map((it, idx) => (
                    <DtcOrderLineItemFields
                      key={idx}
                      idx={idx}
                      item={it}
                      catalog={inventoryPickerRows}
                      idPrefix="b2b-edit"
                      pickerCopy={B2B_LINE_PICKER_COPY}
                      onPickChange={(i, value) =>
                        setEditForm((f) => ({
                          ...f,
                          items: f.items.map((row, j) =>
                            j === i ? applyInventoryPick(row, value, inventoryPickerRows) : row,
                          ),
                        }))
                      }
                      onItemPatch={(i, patch) =>
                        setEditForm((f) => ({
                          ...f,
                          items: f.items.map((row, j) => (j === i ? { ...row, ...patch } : row)),
                        }))
                      }
                      onRemove={(i) =>
                        setEditForm((f) => ({
                          ...f,
                          items: f.items.filter((_, j) => j !== i),
                        }))
                      }
                      disableRemove={false}
                      showLineDiscount
                    />
                  ))}
                </div>
                {(() => {
                  const totals = invoiceDraftTotals(editForm.items)
                  if (totals.lines === 0) return null
                  return (
                    <div className="ml-auto flex w-full max-w-xs flex-col gap-1 text-sm">
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-muted-foreground">Subtotal</span>
                        <span className="tabular-nums">{formatGhs(totals.gross)}</span>
                      </div>
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-muted-foreground">Discount</span>
                        <span className="tabular-nums text-rose-600 dark:text-rose-400">
                          {totals.discount > 0 ? `−${formatGhs(totals.discount)}` : formatGhs(0)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-1 font-medium">
                        <span>Invoice total</span>
                        <span className="tabular-nums">{formatGhs(totals.net)}</span>
                      </div>
                    </div>
                  )
                })()}
                <p className="text-xs text-muted-foreground">
                  Pick from retail / wholesale stock to adjust on-hand when you save. Manual lines do not move
                  inventory. Items also show via the eye icon in the table.
                </p>
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setEditOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={editing}>
                {editing ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Saving
                  </>
                ) : (
                  'Save changes'
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={itemsOpen} onOpenChange={setItemsOpen}>
        <DialogContent className="max-h-[min(90vh,40rem)] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Order items</DialogTitle>
            <DialogDescription>{itemsTitle}</DialogDescription>
          </DialogHeader>

          {itemsForModal.length === 0 ? (
            <div className="py-10 text-center text-sm text-muted-foreground">No items for this invoice.</div>
          ) : (
            <div className="space-y-3">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Product</TableHead>
                    <TableHead className="hidden sm:table-cell">SKU</TableHead>
                    <TableHead className="text-right">Qty</TableHead>
                    <TableHead className="text-right">Unit</TableHead>
                    <TableHead className="text-right">Discount</TableHead>
                    <TableHead className="text-right">Total</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {itemsForModal.map((it, idx) => {
                    const gross = it.qty * it.unitPriceGhs
                    const discount = Math.min(gross, Math.max(0, Number(it.discountGhs) || 0))
                    return (
                      <TableRow key={`${it.name}-${it.sku ?? ''}-${idx}`}>
                        <TableCell className="font-medium">{it.name}</TableCell>
                        <TableCell className="hidden sm:table-cell font-mono text-xs text-muted-foreground">
                          {it.sku ?? '—'}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{it.qty}</TableCell>
                        <TableCell className="text-right tabular-nums">{formatGhs(it.unitPriceGhs)}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {discount > 0 ? `−${formatGhs(discount)}` : '—'}
                        </TableCell>
                        <TableCell className="text-right font-semibold tabular-nums">
                          {formatGhs(Math.max(0, gross - discount))}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>

              {(() => {
                const gross = itemsForModal.reduce((s, it) => s + it.qty * it.unitPriceGhs, 0)
                const discount = itemsForModal.reduce((s, it) => {
                  const line = it.qty * it.unitPriceGhs
                  return s + Math.min(line, Math.max(0, Number(it.discountGhs) || 0))
                }, 0)
                return (
                  <div className="ml-auto flex w-full max-w-xs flex-col gap-1 text-sm">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-muted-foreground">Subtotal</span>
                      <span className="tabular-nums">{formatGhs(gross)}</span>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-muted-foreground">Discount</span>
                      <span className="tabular-nums">
                        {discount > 0 ? `−${formatGhs(discount)}` : formatGhs(0)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-1 font-medium">
                      <span>Invoice total</span>
                      <span className="tabular-nums">{formatGhs(Math.max(0, gross - discount))}</span>
                    </div>
                  </div>
                )
              })()}
            </div>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setItemsOpen(false)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={paymentOpen}
        onOpenChange={(open) => {
          setPaymentOpen(open)
          if (!open) {
            setPaymentInvoice(null)
            setPaymentForm(emptyPaymentForm())
          }
        }}
      >
        <DialogContent className="max-h-[min(90vh,40rem)] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Payments</DialogTitle>
            <DialogDescription>
              {paymentInvoice
                ? `${paymentInvoice.outletName} · ${paymentInvoice.invoiceNumber} · balance ${formatGhs(paymentInvoice.balanceGhs)}`
                : 'Record installment receipts against this invoice.'}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="rounded-lg border border-border/60 bg-muted/30 p-3 text-sm">
              <div className="flex justify-between gap-3">
                <span className="text-muted-foreground">Invoice amount</span>
                <span className="tabular-nums">
                  {paymentInvoice ? formatGhs(paymentInvoice.amountGhs) : '—'}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-muted-foreground">Paid to date</span>
                <span className="tabular-nums font-medium">
                  {paymentInvoice ? formatGhs(paymentInvoice.paidGhs) : '—'}
                </span>
              </div>
              <div className="flex justify-between gap-3 border-t border-border/50 pt-1 mt-1">
                <span className="text-muted-foreground">Balance</span>
                <span className="tabular-nums font-semibold">
                  {paymentInvoice ? formatGhs(paymentInvoice.balanceGhs) : '—'}
                </span>
              </div>
            </div>

            <div className="space-y-2">
              <p className="text-sm font-medium">Payment history</p>
              {(paymentInvoice?.payments?.length ?? 0) === 0 ? (
                <p className="text-sm text-muted-foreground">No payments recorded yet.</p>
              ) : (
                <div className="overflow-hidden rounded-md border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Date</TableHead>
                        <TableHead className="text-right">Amount</TableHead>
                        <TableHead className="hidden sm:table-cell">Method</TableHead>
                        <TableHead className="w-10" />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(paymentInvoice?.payments ?? []).map((p) => (
                        <TableRow key={p.id}>
                          <TableCell className="text-sm">
                            <div>{format(new Date(p.paidAt), 'd MMM yyyy')}</div>
                            <div className="text-[11px] text-muted-foreground">
                              {format(new Date(p.paidAt), 'MMM yyyy')}
                            </div>
                            {p.note ? (
                              <div className="text-xs text-muted-foreground">{p.note}</div>
                            ) : null}
                          </TableCell>
                          <TableCell className="text-right tabular-nums font-medium">
                            {formatGhs(p.amountGhs)}
                          </TableCell>
                          <TableCell className="hidden sm:table-cell text-xs text-muted-foreground">
                            {p.paymentMethod ? p.paymentMethod.replace(/_/g, ' ') : '—'}
                          </TableCell>
                          <TableCell className="text-right">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 text-destructive hover:text-destructive"
                              disabled={removingPaymentId === p.id}
                              onClick={() => void removePayment(p.id)}
                              aria-label="Remove payment"
                            >
                              {removingPaymentId === p.id ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                              ) : (
                                <Trash2 className="h-4 w-4" />
                              )}
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </div>

            <form onSubmit={submitPayment} className="space-y-3 border-t border-border pt-4">
              <p className="text-sm font-medium">Record payment</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="b2b-pay-amt">Amount (GHS)</Label>
                  <Input
                    id="b2b-pay-amt"
                    inputMode="decimal"
                    value={paymentForm.amountGhs}
                    onChange={(e) =>
                      setPaymentForm((f) => ({ ...f, amountGhs: e.target.value }))
                    }
                    placeholder="0.00"
                    required
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="b2b-pay-date">Received date</Label>
                  <Input
                    id="b2b-pay-date"
                    type="date"
                    value={paymentForm.paidDate}
                    onChange={(e) =>
                      setPaymentForm((f) => ({ ...f, paidDate: e.target.value }))
                    }
                    required
                  />
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label>Method</Label>
                  <Select
                    value={paymentForm.paymentMethod}
                    onValueChange={(v) =>
                      setPaymentForm((f) => ({
                        ...f,
                        paymentMethod: v as typeof f.paymentMethod,
                      }))
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="momo">MoMo</SelectItem>
                      <SelectItem value="cash">Cash</SelectItem>
                      <SelectItem value="bank_transfer">Bank transfer</SelectItem>
                      <SelectItem value="cheque">Cheque</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="b2b-pay-note">Note</Label>
                  <Input
                    id="b2b-pay-note"
                    value={paymentForm.note}
                    onChange={(e) =>
                      setPaymentForm((f) => ({ ...f, note: e.target.value }))
                    }
                    placeholder="Optional"
                  />
                </div>
              </div>
              <DialogFooter className="gap-2 sm:gap-0">
                <Button type="button" variant="outline" onClick={() => setPaymentOpen(false)}>
                  Close
                </Button>
                <Button type="submit" disabled={paymentSaving}>
                  {paymentSaving ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      Saving…
                    </>
                  ) : (
                    'Add payment'
                  )}
                </Button>
              </DialogFooter>
            </form>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={customOpen} onOpenChange={setCustomOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Custom range</DialogTitle>
            <DialogDescription>Filter by invoice date (inclusive).</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="b2b-custom-start">From</Label>
              <Input
                id="b2b-custom-start"
                type="date"
                value={customDraft.start}
                onChange={(e) => setCustomDraft((d) => ({ ...d, start: e.target.value }))}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="b2b-custom-end">To</Label>
              <Input
                id="b2b-custom-end"
                type="date"
                value={customDraft.end}
                onChange={(e) => setCustomDraft((d) => ({ ...d, end: e.target.value }))}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setCustomOpen(false)}
            >
              Cancel
            </Button>
            <Button type="button" onClick={saveCustom}>
              Apply
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
