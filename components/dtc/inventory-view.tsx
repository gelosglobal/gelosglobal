'use client'

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { endOfDay, format, startOfDay, startOfMonth, startOfWeek, subDays } from 'date-fns'
import {
  AlertTriangle,
  BadgeDollarSign,
  Banknote,
  Download,
  Loader2,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  TrendingUp,
  Truck,
  Warehouse,
} from 'lucide-react'
import { toast } from 'sonner'
import { DtcPageHeader } from '@/components/dtc/dtc-page-header'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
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
import type { StockHealth } from '@/lib/dtc-inventory'
import { formatGhs } from '@/lib/dtc-orders'

function InventoryKpiCard({
  label,
  value,
  subtitle,
  icon: Icon,
  iconWrapClass,
  iconClass,
  valueClassName,
}: {
  label: string
  value: ReactNode
  subtitle: ReactNode
  icon: LucideIcon
  iconWrapClass: string
  iconClass: string
  valueClassName?: string
}) {
  return (
    <Card className="dashboard-card p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
          <p className={cn('mt-2 text-2xl font-bold tabular-nums text-foreground', valueClassName)}>
            {value}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">{subtitle}</p>
        </div>
        <div className={cn('shrink-0 rounded-2xl p-3', iconWrapClass)}>
          <Icon className={cn('h-5 w-5', iconClass)} />
        </div>
      </div>
    </Card>
  )
}

type InventoryRow = {
  id: string
  sku: string
  name: string
  warehouse: string
  costGhs: number | null
  priceGhs: number | null
  onHand: number
  safetyStock: number
  dailyDemand: number
  /** Stored manual units/day when shown separately from order-derived velocity (GET). */
  dailyDemandStored?: number
  daysCover: number | null
  health: StockHealth
  inTransitValue: number
  createdAt: string
  updatedAt: string
}

type StatsPayload = {
  skusTracked: number
  belowSafety: number
  inTransitTotalGhs: number
}

const WAREHOUSE_PRESETS = [
  'Main FC',
  'Web fulfilment',
  'B2B hub',
  'Accra hub',
  'Tema DC',
] as const

const DTC_EDIT_WH_CUSTOM = '__dtc_inv_wh_custom__'

type PeriodPreset = 'today' | '7d' | 'week' | 'month' | 'custom'

type OrderForProfit = {
  orderedAt: string
  discountGhs: number
  items: Array<{
    sku?: string
    inventoryItemId?: string
    qty: number
    unitPrice: number
  }>
}

function dateInputValue(date: Date) {
  return format(date, 'yyyy-MM-dd')
}

function periodBounds(
  preset: PeriodPreset,
  customFrom: string,
  customTo: string,
): { start: Date; end: Date; label: string } | { error: string } {
  const now = new Date()
  if (preset === 'today') {
    return { start: startOfDay(now), end: now, label: 'Today' }
  }
  if (preset === '7d') {
    const start = startOfDay(subDays(now, 6))
    return { start, end: now, label: 'Last 7 days' }
  }
  if (preset === 'week') {
    const start = startOfWeek(now, { weekStartsOn: 1 })
    return { start, end: now, label: 'This week' }
  }
  if (preset === 'month') {
    return { start: startOfMonth(now), end: now, label: 'This month' }
  }
  const from = new Date(`${customFrom}T00:00:00`)
  const to = new Date(`${customTo}T00:00:00`)
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
    return { error: 'Pick a start and end date' }
  }
  if (from.getTime() > to.getTime()) return { error: 'Start must be before end' }
  return {
    start: startOfDay(from),
    end: endOfDay(to),
    label: `${format(from, 'd MMM')} – ${format(to, 'd MMM yyyy')}`,
  }
}

function readOrders(raw: unknown): OrderForProfit[] {
  if (!Array.isArray(raw)) return []
  const orders: OrderForProfit[] = []
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue
    const record = row as Record<string, unknown>
    if (typeof record.orderedAt !== 'string') continue
    const items = Array.isArray(record.items)
      ? record.items.flatMap((item) => {
          if (!item || typeof item !== 'object') return []
          const line = item as Record<string, unknown>
          const qty = Number(line.qty)
          const unitPrice = Number(line.unitPrice)
          if (!Number.isFinite(qty) || !Number.isFinite(unitPrice)) return []
          return [
            {
              sku: typeof line.sku === 'string' ? line.sku : undefined,
              inventoryItemId:
                typeof line.inventoryItemId === 'string' ? line.inventoryItemId : undefined,
              qty,
              unitPrice,
            },
          ]
        })
      : []
    orders.push({
      orderedAt: record.orderedAt,
      discountGhs: Number(record.discountGhs) || 0,
      items,
    })
  }
  return orders
}

export function DtcInventoryView({ canDelete = false }: { canDelete?: boolean }) {
  const [items, setItems] = useState<InventoryRow[]>([])
  const [stats, setStats] = useState<StatsPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [warehouseFilter, setWarehouseFilter] = useState<string>('all')
  const [healthFilter, setHealthFilter] = useState<'all' | StockHealth>('all')
  const [orders, setOrders] = useState<OrderForProfit[]>([])
  const [ordersError, setOrdersError] = useState(false)
  const [period, setPeriod] = useState<PeriodPreset>('month')
  const [customFrom, setCustomFrom] = useState(() => dateInputValue(startOfMonth(new Date())))
  const [customTo, setCustomTo] = useState(() => dateInputValue(new Date()))

  const [createOpen, setCreateOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [createForm, setCreateForm] = useState<{
    sku: string
    name: string
    warehouse: string
    costGhs: string
    priceGhs: string
    onHand: string
    safetyStock: string
    inTransitValue: string
  }>({
    sku: '',
    name: '',
    warehouse: WAREHOUSE_PRESETS[0],
    costGhs: '',
    priceGhs: '',
    onHand: '',
    safetyStock: '',
    inTransitValue: '',
  })

  const [editOpen, setEditOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const [editRow, setEditRow] = useState<InventoryRow | null>(null)
  const [editWarehouseMode, setEditWarehouseMode] = useState<'select' | 'custom'>('select')
  const [editForm, setEditForm] = useState({
    sku: '',
    name: '',
    warehouse: '',
    costGhs: '',
    priceGhs: '',
    onHand: '',
    safetyStock: '',
    inTransitValue: '',
    dailyDemand: '',
  })
  const [deleteRow, setDeleteRow] = useState<InventoryRow | null>(null)
  const [deleting, setDeleting] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [res, orderRes] = await Promise.all([
        fetch('/api/dtc/inventory', { credentials: 'include' }),
        fetch('/api/dtc/orders', { credentials: 'include' }),
      ])
      if (res.status === 401 || orderRes.status === 401) {
        toast.error('Session expired. Sign in again.')
        return
      }
      if (!res.ok) throw new Error('Failed to load inventory')
      const data = (await res.json()) as {
        items: InventoryRow[]
        stats: StatsPayload
      }
      setItems(data.items)
      setStats(data.stats)
      if (!orderRes.ok) {
        setOrders([])
        setOrdersError(true)
      } else {
        const orderData = (await orderRes.json()) as { orders?: unknown }
        setOrders(readOrders(orderData.orders))
        setOrdersError(false)
      }
    } catch {
      toast.error('Could not load inventory')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const warehouseOptions = useMemo(() => {
    const fromData = new Set<string>()
    for (const row of items) {
      if (row.warehouse) fromData.add(row.warehouse)
    }
    for (const w of WAREHOUSE_PRESETS) fromData.add(w)
    return Array.from(fromData).sort((a, b) => a.localeCompare(b))
  }, [items])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return items.filter((row) => {
      if (warehouseFilter !== 'all' && row.warehouse !== warehouseFilter) {
        return false
      }
      if (healthFilter !== 'all' && row.health !== healthFilter) {
        return false
      }
      if (!q) return true
      return (
        row.sku.toLowerCase().includes(q) ||
        row.name.toLowerCase().includes(q) ||
        row.warehouse.toLowerCase().includes(q)
      )
    })
  }, [items, query, warehouseFilter, healthFilter])

  const inventoryInsights = useMemo(() => {
    let ok = 0
    let low = 0
    let critical = 0
    let totalOnHand = 0
    let daysCoverSum = 0
    let daysCoverCount = 0
    let costValueGhs = 0
    let costUnits = 0
    let costMissing = 0
    let priceValueGhs = 0
    let priceUnits = 0
    let priceMissing = 0

    for (const row of items) {
      if (row.health === 'ok') ok += 1
      else if (row.health === 'low') low += 1
      else critical += 1
      totalOnHand += row.onHand
      if (row.daysCover !== null && Number.isFinite(row.daysCover)) {
        daysCoverSum += row.daysCover
        daysCoverCount += 1
      }
      if (typeof row.costGhs === 'number' && Number.isFinite(row.costGhs)) {
        costValueGhs += row.onHand * row.costGhs
        costUnits += row.onHand
      } else {
        costMissing += 1
      }
      if (typeof row.priceGhs === 'number' && Number.isFinite(row.priceGhs)) {
        priceValueGhs += row.onHand * row.priceGhs
        priceUnits += row.onHand
      } else {
        priceMissing += 1
      }
    }

    const tracked = items.length
    const healthyPct = tracked > 0 ? (ok / tracked) * 100 : null
    const avgDaysCover = daysCoverCount > 0 ? daysCoverSum / daysCoverCount : null

    return {
      ok,
      low,
      critical,
      totalOnHand,
      healthyPct,
      avgDaysCover,
      costValueGhs,
      costUnits,
      costMissing,
      priceValueGhs,
      priceUnits,
      priceMissing,
    }
  }, [items])

  const periodProfit = useMemo(() => {
    const bounds = periodBounds(period, customFrom, customTo)
    if ('error' in bounds) {
      return {
        label: 'Custom',
        error: bounds.error,
        profitGhs: 0,
        revenueGhs: 0,
        orderCount: 0,
        uncostedUnits: 0,
      }
    }
    const byId = new Map(items.map((row) => [row.id, row]))
    const bySku = new Map(items.map((row) => [row.sku.trim().toUpperCase(), row]))
    let revenueGhs = 0
    let costGhs = 0
    let orderCount = 0
    let uncostedUnits = 0
    for (const order of orders) {
      const when = new Date(order.orderedAt)
      if (Number.isNaN(when.getTime())) continue
      if (when < bounds.start || when > bounds.end) continue
      orderCount += 1
      const subtotal = order.items.reduce((sum, item) => sum + item.qty * item.unitPrice, 0)
      const discount = Math.min(Math.max(0, order.discountGhs), subtotal)
      for (const item of order.items) {
        const lineRevenue = item.qty * item.unitPrice
        const share = subtotal > 0 ? lineRevenue / subtotal : 0
        const matched =
          (item.inventoryItemId ? byId.get(item.inventoryItemId) : undefined) ??
          (item.sku ? bySku.get(item.sku.trim().toUpperCase()) : undefined)
        const unitCost = matched?.costGhs
        if (typeof unitCost !== 'number' || !Number.isFinite(unitCost)) {
          uncostedUnits += item.qty
          continue
        }
        revenueGhs += lineRevenue - discount * share
        costGhs += item.qty * unitCost
      }
    }
    return {
      label: bounds.label,
      error: null as string | null,
      profitGhs: revenueGhs - costGhs,
      revenueGhs,
      orderCount,
      uncostedUnits,
    }
  }, [customFrom, customTo, items, orders, period])

  const editSkuDuplicate = useMemo(() => {
    if (!editOpen || !editRow) return false
    const key = editForm.sku.trim().toUpperCase()
    if (!key) return false
    return items.some(
      (r) => r.id !== editRow.id && r.sku.trim().toUpperCase() === key,
    )
  }, [editOpen, editRow, editForm.sku, items])

  function openEdit(row: InventoryRow) {
    setEditRow(row)
    setEditWarehouseMode(
      warehouseOptions.includes(row.warehouse) ? 'select' : 'custom',
    )
    setEditForm({
      sku: row.sku,
      name: row.name,
      warehouse: row.warehouse,
      costGhs: row.costGhs == null ? '' : String(row.costGhs),
      priceGhs: row.priceGhs == null ? '' : String(row.priceGhs),
      onHand: String(row.onHand),
      safetyStock: String(row.safetyStock),
      inTransitValue: String(row.inTransitValue),
      dailyDemand:
        row.dailyDemandStored != null && row.dailyDemandStored > 0
          ? String(row.dailyDemandStored)
          : '',
    })
    setEditOpen(true)
  }

  async function handleEditSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!editRow) return

    const sku = editForm.sku.trim()
    if (!sku) {
      toast.error('SKU is required')
      return
    }
    if (editSkuDuplicate) return

    const name = editForm.name.trim()
    const warehouse = editForm.warehouse.trim()
    if (!name || !warehouse) {
      toast.error('Name and warehouse are required')
      return
    }

    const costGhs = editForm.costGhs.trim() === '' ? null : Number(editForm.costGhs)
    const priceGhs = editForm.priceGhs.trim() === '' ? null : Number(editForm.priceGhs)
    const onHand = Number(editForm.onHand)
    const safetyStock = Number(editForm.safetyStock)
    const inTransitValue = Number(editForm.inTransitValue)
    const dailyDemandRaw = editForm.dailyDemand.trim()
    const dailyDemand = dailyDemandRaw === '' ? 0 : Number(dailyDemandRaw)
    if (
      (costGhs !== null && (!Number.isFinite(costGhs) || costGhs < 0)) ||
      (priceGhs !== null && (!Number.isFinite(priceGhs) || priceGhs < 0)) ||
      !Number.isFinite(onHand) ||
      !Number.isFinite(safetyStock) ||
      !Number.isFinite(inTransitValue) ||
      !Number.isFinite(dailyDemand) ||
      onHand < 0 ||
      safetyStock < 0 ||
      inTransitValue < 0 ||
      dailyDemand < 0
    ) {
      toast.error('Enter valid numbers for stock fields')
      return
    }

    setEditing(true)
    try {
      const res = await fetch(`/api/dtc/inventory/${editRow.id}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sku,
          name,
          warehouse,
          costGhs,
          priceGhs,
          onHand,
          safetyStock,
          inTransitValue,
          dailyDemand,
        }),
      })
      if (res.status === 401) {
        toast.error('Session expired. Sign in again.')
        return
      }
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        if (res.status === 409) {
          toast.error(err.error ?? 'That SKU is already in use.')
          return
        }
        throw new Error(err.error ?? 'Update failed')
      }
      toast.success('Stock updated')
      setEditOpen(false)
      setEditRow(null)
      setEditWarehouseMode('select')
      void load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not update')
    } finally {
      setEditing(false)
    }
  }

  async function confirmDelete() {
    if (!deleteRow) return
    setDeleting(true)
    try {
      const res = await fetch(`/api/dtc/inventory/${deleteRow.id}`, {
        method: 'DELETE',
        credentials: 'include',
      })
      if (res.status === 401) {
        toast.error('Session expired. Sign in again.')
        return
      }
      if (res.status === 403) {
        toast.error('Only master admins can delete products.')
        return
      }
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(err.error ?? 'Delete failed')
      }
      toast.success(`Deleted ${deleteRow.sku}`)
      setDeleteRow(null)
      void load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not delete')
    } finally {
      setDeleting(false)
    }
  }

  function handleExport() {
    if (items.length === 0) {
      toast.message('No rows to export yet')
      return
    }
    const header = [
      'sku',
      'name',
      'warehouse',
      'onHand',
      'safetyStock',
      'dailyDemand',
      'daysCover',
      'health',
      'inTransitValue',
      'updatedAt',
    ]
    const lines = [
      header.join(','),
      ...items.map((r) =>
        [
          r.sku,
          `"${r.name.replace(/"/g, '""')}"`,
          `"${r.warehouse.replace(/"/g, '""')}"`,
          r.onHand,
          r.safetyStock,
          r.dailyDemand,
          r.daysCover ?? '',
          r.health,
          r.inTransitValue,
          r.updatedAt,
        ].join(','),
      ),
    ]
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `dtc-inventory-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(url)
    toast.success('Download started')
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault()
    const sku = createForm.sku.trim()
    const name = createForm.name.trim()
    if (!sku || !name) {
      toast.error('SKU and product name are required')
      return
    }
    const costGhs = createForm.costGhs.trim() === '' ? undefined : Number(createForm.costGhs)
    const priceGhs = createForm.priceGhs.trim() === '' ? undefined : Number(createForm.priceGhs)
    const onHand = Number(createForm.onHand)
    const safetyStock = Number(createForm.safetyStock)
    const inTransitValue = Number(createForm.inTransitValue)
    if (
      (costGhs !== undefined && (!Number.isFinite(costGhs) || costGhs < 0)) ||
      (priceGhs !== undefined && (!Number.isFinite(priceGhs) || priceGhs < 0)) ||
      !Number.isFinite(onHand) ||
      !Number.isFinite(safetyStock) ||
      !Number.isFinite(inTransitValue)
    ) {
      toast.error('Enter valid numbers for stock fields')
      return
    }
    setCreating(true)
    try {
      const res = await fetch('/api/dtc/inventory', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sku,
          name,
          warehouse: createForm.warehouse,
          costGhs,
          priceGhs,
          onHand,
          safetyStock,
          inTransitValue,
        }),
      })
      if (res.status === 401) {
        toast.error('Session expired. Sign in again.')
        return
      }
      if (res.status === 409) {
        toast.error('That SKU already exists')
        return
      }
      if (!res.ok) throw new Error('Create failed')
      toast.success('SKU added')
      setCreateOpen(false)
      setCreateForm({
        sku: '',
        name: '',
        warehouse: WAREHOUSE_PRESETS[0],
        costGhs: '',
        priceGhs: '',
        onHand: '',
        safetyStock: '',
        inTransitValue: '',
      })
      void load()
    } catch {
      toast.error('Could not add SKU')
    } finally {
      setCreating(false)
    }
  }

  return (
    <div className="flex min-h-0 flex-col">
      <DtcPageHeader
        title="DTC Inventory"
        description="Sell-out stock levels for web and fulfilment centres. Days of cover helps prioritise replenishment."
        actions={
          <div className="flex flex-wrap items-center gap-2">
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
              onClick={handleExport}
              disabled={loading || items.length === 0}
            >
              <Download className="h-4 w-4" />
              Export CSV
            </Button>
            <Dialog open={createOpen} onOpenChange={setCreateOpen}>
              <DialogTrigger asChild>
                <Button size="sm" className="gap-1.5">
                  <Plus className="h-4 w-4" />
                  Add SKU
                </Button>
              </DialogTrigger>
              <DialogContent className="sm:max-w-lg">
                <form onSubmit={handleCreate}>
                  <DialogHeader>
                    <DialogTitle>Add inventory SKU</DialogTitle>
                    <DialogDescription>
                      Track on-hand units, safety stock, and demand to surface days of cover and
                      health.
                    </DialogDescription>
                  </DialogHeader>
                  <div className="grid gap-4 py-4">
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div className="space-y-2">
                        <Label htmlFor="inv-sku">SKU</Label>
                        <Input
                          id="inv-sku"
                          className="font-mono"
                          value={createForm.sku}
                          onChange={(e) =>
                            setCreateForm((f) => ({ ...f, sku: e.target.value }))
                          }
                          placeholder="GLO-CHAR-100"
                          autoComplete="off"
                          required
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="inv-wh">Warehouse</Label>
                        <Select
                          value={createForm.warehouse}
                          onValueChange={(v) =>
                            setCreateForm((f) => ({ ...f, warehouse: v }))
                          }
                        >
                          <SelectTrigger id="inv-wh">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {WAREHOUSE_PRESETS.map((w) => (
                              <SelectItem key={w} value={w}>
                                {w}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="inv-name">Product name</Label>
                      <Input
                        id="inv-name"
                        value={createForm.name}
                        onChange={(e) =>
                          setCreateForm((f) => ({ ...f, name: e.target.value }))
                        }
                        placeholder="Charcoal toothpaste"
                        required
                      />
                    </div>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="space-y-2">
                        <Label htmlFor="inv-cost">Cost (GHS)</Label>
                        <Input
                          id="inv-cost"
                          inputMode="decimal"
                          value={createForm.costGhs}
                          onChange={(e) =>
                            setCreateForm((f) => ({ ...f, costGhs: e.target.value }))
                          }
                          placeholder="Optional"
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="inv-price">Price (GHS)</Label>
                        <Input
                          id="inv-price"
                          inputMode="decimal"
                          value={createForm.priceGhs}
                          onChange={(e) =>
                            setCreateForm((f) => ({ ...f, priceGhs: e.target.value }))
                          }
                          placeholder="Optional"
                        />
                      </div>
                    </div>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="space-y-2">
                        <Label htmlFor="inv-on">On hand (units)</Label>
                        <Input
                          id="inv-on"
                          inputMode="numeric"
                          value={createForm.onHand}
                          onChange={(e) =>
                            setCreateForm((f) => ({ ...f, onHand: e.target.value }))
                          }
                          placeholder="240"
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="inv-safe">Safety stock</Label>
                        <Input
                          id="inv-safe"
                          inputMode="numeric"
                          value={createForm.safetyStock}
                          onChange={(e) =>
                            setCreateForm((f) => ({ ...f, safetyStock: e.target.value }))
                          }
                          placeholder="80"
                        />
                      </div>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="inv-transit">In transit (GHS)</Label>
                      <Input
                        id="inv-transit"
                        inputMode="decimal"
                        value={createForm.inTransitValue}
                        onChange={(e) =>
                          setCreateForm((f) => ({
                            ...f,
                            inTransitValue: e.target.value,
                          }))
                        }
                        placeholder="0"
                      />
                    </div>
                  </div>
                  <DialogFooter>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setCreateOpen(false)}
                    >
                      Cancel
                    </Button>
                    <Button type="submit" disabled={creating}>
                      {creating ? (
                        <>
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                          Saving
                        </>
                      ) : (
                        'Save SKU'
                      )}
                    </Button>
                  </DialogFooter>
                </form>
              </DialogContent>
            </Dialog>
          </div>
        }
      />

      <div className="flex-1 space-y-6 p-4 sm:p-6 lg:p-8">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <InventoryKpiCard
            label="SKUs tracked"
            value={loading ? '—' : (stats?.skusTracked ?? 0).toLocaleString()}
            subtitle={
              loading
                ? 'Active inventory lines'
                : `${inventoryInsights.totalOnHand.toLocaleString()} units on hand`
            }
            icon={Package}
            iconWrapClass="bg-primary/10"
            iconClass="text-primary"
          />
          <InventoryKpiCard
            label="Below safety"
            value={loading ? '—' : (stats?.belowSafety ?? 0).toLocaleString()}
            subtitle="SKUs under safety stock level"
            icon={AlertTriangle}
            iconWrapClass="bg-amber-500/10"
            iconClass="text-amber-600 dark:text-amber-400"
          />
          <InventoryKpiCard
            label="Critical"
            value={loading ? '—' : inventoryInsights.critical.toLocaleString()}
            subtitle={
              loading
                ? 'Needs immediate replenishment'
                : `${inventoryInsights.low.toLocaleString()} low · ${inventoryInsights.ok.toLocaleString()} healthy`
            }
            icon={AlertTriangle}
            iconWrapClass="bg-red-500/10"
            iconClass="text-red-600 dark:text-red-400"
          />
          <InventoryKpiCard
            label="In transit"
            value={loading ? '—' : formatGhs(stats?.inTransitTotalGhs ?? 0)}
            subtitle="Open PO / inbound value"
            icon={Truck}
            iconWrapClass="bg-sky-500/10"
            iconClass="text-sky-600 dark:text-sky-400"
          />
        </div>

        <div className="space-y-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-foreground">Stock value and profit</p>
              <p className="text-xs text-muted-foreground">
                Cost and price are the stock on hand now. Profit is DTC orders in the selected period.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Select value={period} onValueChange={(value) => setPeriod(value as PeriodPreset)}>
                <SelectTrigger className="h-9 w-[150px]" aria-label="Profit period">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="today">Today</SelectItem>
                  <SelectItem value="7d">Last 7 days</SelectItem>
                  <SelectItem value="week">This week</SelectItem>
                  <SelectItem value="month">This month</SelectItem>
                  <SelectItem value="custom">Custom</SelectItem>
                </SelectContent>
              </Select>
              {period === 'custom' ? (
                <>
                  <Input
                    type="date"
                    value={customFrom}
                    onChange={(event) => setCustomFrom(event.target.value)}
                    className="h-9 w-[9.75rem]"
                    aria-label="Profit period start"
                  />
                  <span className="text-xs text-muted-foreground">to</span>
                  <Input
                    type="date"
                    value={customTo}
                    onChange={(event) => setCustomTo(event.target.value)}
                    className="h-9 w-[9.75rem]"
                    aria-label="Profit period end"
                  />
                </>
              ) : null}
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            <InventoryKpiCard
              label="Cost stock value"
              value={loading ? '—' : formatGhs(inventoryInsights.costValueGhs)}
              valueClassName="text-xl leading-tight"
              subtitle={
                loading
                  ? 'On hand × cost'
                  : `${inventoryInsights.costUnits.toLocaleString()} units${
                      inventoryInsights.costMissing > 0
                        ? ` · ${inventoryInsights.costMissing} SKU${inventoryInsights.costMissing === 1 ? '' : 's'} with no cost`
                        : ''
                    }`
              }
              icon={Banknote}
              iconWrapClass="bg-slate-500/10"
              iconClass="text-slate-600 dark:text-slate-300"
            />
            <InventoryKpiCard
              label="Price stock value"
              value={loading ? '—' : formatGhs(inventoryInsights.priceValueGhs)}
              valueClassName="text-xl leading-tight"
              subtitle={
                loading
                  ? 'On hand × selling price'
                  : `${inventoryInsights.priceUnits.toLocaleString()} units${
                      inventoryInsights.priceMissing > 0
                        ? ` · ${inventoryInsights.priceMissing} SKU${inventoryInsights.priceMissing === 1 ? '' : 's'} with no price`
                        : ''
                    }`
              }
              icon={BadgeDollarSign}
              iconWrapClass="bg-primary/10"
              iconClass="text-primary"
            />
            <InventoryKpiCard
              label="Profit"
              value={
                loading || ordersError || periodProfit.error
                  ? '—'
                  : formatGhs(periodProfit.profitGhs)
              }
              valueClassName="text-xl leading-tight"
              subtitle={
                loading
                  ? 'Sold price minus cost'
                  : ordersError
                    ? 'Could not load orders'
                    : periodProfit.error
                      ? periodProfit.error
                      : `${periodProfit.label} · ${periodProfit.orderCount.toLocaleString()} order${periodProfit.orderCount === 1 ? '' : 's'} · ${formatGhs(periodProfit.revenueGhs)} sold${
                          periodProfit.uncostedUnits > 0
                            ? ` · ${periodProfit.uncostedUnits.toLocaleString()} units with no cost left out`
                            : ''
                        }`
              }
              icon={TrendingUp}
              iconWrapClass="bg-emerald-500/10"
              iconClass="text-emerald-600 dark:text-emerald-400"
            />
          </div>
        </div>

        <Card className="dashboard-card p-4 sm:p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-sm font-semibold text-foreground">Stock health snapshot</p>
              <p className="text-xs text-muted-foreground">
                {loading
                  ? 'Calculating…'
                  : inventoryInsights.avgDaysCover !== null
                    ? `Avg ${Math.round(inventoryInsights.avgDaysCover)} days of cover across SKUs`
                    : 'Days of cover from demand velocity'}
              </p>
            </div>
            <p className="text-xl font-bold tabular-nums text-foreground">
              {loading || inventoryInsights.healthyPct === null
                ? '—'
                : `${inventoryInsights.healthyPct.toFixed(0)}%`}
            </p>
          </div>
          <div className="flex h-2.5 overflow-hidden rounded-full bg-muted">
            {loading || items.length === 0 ? (
              <div className="h-full w-0 rounded-full bg-primary" />
            ) : (
              <>
                <div
                  className="h-full bg-emerald-500 transition-all duration-300"
                  style={{ width: `${(inventoryInsights.ok / items.length) * 100}%` }}
                />
                <div
                  className="h-full bg-amber-500 transition-all duration-300"
                  style={{ width: `${(inventoryInsights.low / items.length) * 100}%` }}
                />
                <div
                  className="h-full bg-red-500 transition-all duration-300"
                  style={{ width: `${(inventoryInsights.critical / items.length) * 100}%` }}
                />
              </>
            )}
          </div>
          <div className="mt-2 flex flex-wrap gap-3 text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-emerald-500" />
              OK {loading ? '—' : inventoryInsights.ok}
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-amber-500" />
              Low {loading ? '—' : inventoryInsights.low}
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-red-500" />
              Critical {loading ? '—' : inventoryInsights.critical}
            </span>
          </div>
        </Card>

        <Card className="dashboard-card p-4 sm:p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <SlidersHorizontal className="h-4 w-4 text-muted-foreground" />
              <h2 className="text-sm font-semibold text-foreground">Filter inventory</h2>
            </div>
            {query || warehouseFilter !== 'all' || healthFilter !== 'all' ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setQuery('')
                  setWarehouseFilter('all')
                  setHealthFilter('all')
                }}
              >
                Reset filters
              </Button>
            ) : null}
          </div>
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
            <div className="space-y-2">
              <Label htmlFor="inv-search" className="text-muted-foreground">
                Search SKUs
              </Label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="inv-search"
                  placeholder="SKU, product name, warehouse…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  className="pl-9"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <div className="w-full space-y-2 sm:w-52">
                <Label className="flex items-center gap-1.5 text-muted-foreground">
                  <Warehouse className="h-3.5 w-3.5" />
                  Warehouse
                </Label>
                <Select value={warehouseFilter} onValueChange={setWarehouseFilter}>
                  <SelectTrigger>
                    <SelectValue placeholder="All warehouses" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All warehouses</SelectItem>
                    {warehouseOptions.map((w) => (
                      <SelectItem key={w} value={w}>
                        {w}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="w-full space-y-2 sm:w-44">
                <Label className="text-muted-foreground">Stock status</Label>
                <Select
                  value={healthFilter}
                  onValueChange={(v) => setHealthFilter(v as 'all' | StockHealth)}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="All statuses" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All statuses</SelectItem>
                    <SelectItem value="ok">OK</SelectItem>
                    <SelectItem value="low">Low stock</SelectItem>
                    <SelectItem value="critical">Critical</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>
        </Card>

        <Card className="dashboard-card overflow-hidden p-0">
          <div className="border-b border-border/60 px-4 py-3 sm:px-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-foreground">Inventory lines</h2>
                {!loading ? (
                  <Badge variant="secondary" className="tabular-nums">
                    {filtered.length.toLocaleString()}
                  </Badge>
                ) : null}
              </div>
            </div>
          </div>
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-16 text-muted-foreground">
              <Loader2 className="h-8 w-8 animate-spin" />
              Loading inventory…
            </div>
          ) : items.length === 0 ? (
            <Empty className="border-0 py-16">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Warehouse className="h-6 w-6" />
                </EmptyMedia>
                <EmptyTitle>No SKUs yet</EmptyTitle>
                <EmptyDescription>
                  Add your first SKU to track on-hand stock, safety levels, and days of cover
                  across warehouses.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : filtered.length === 0 ? (
            <Empty className="border-0 py-16">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Package className="h-6 w-6" />
                </EmptyMedia>
                <EmptyTitle>No lines match your filters</EmptyTitle>
                <EmptyDescription>
                  Try another search, warehouse, or stock status — or reset filters.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <div className="overflow-x-auto">
            <Table>
              <TableHeader className="sticky top-0 z-10 bg-card">
                <TableRow>
                  <TableHead>Product</TableHead>
                  <TableHead className="hidden sm:table-cell">SKU</TableHead>
                  <TableHead className="hidden lg:table-cell text-right">Cost</TableHead>
                  <TableHead className="hidden lg:table-cell text-right">Price</TableHead>
                  <TableHead className="hidden lg:table-cell text-right">Margin</TableHead>
                  <TableHead>Stock</TableHead>
                  <TableHead className="hidden md:table-cell text-center">Reorder</TableHead>
                  <TableHead className="hidden md:table-cell text-right">Velocity</TableHead>
                  <TableHead className="hidden md:table-cell text-right">Days Left</TableHead>
                  <TableHead className="text-right">Status</TableHead>
                  <TableHead className="w-[52px] text-right" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="font-medium">{row.name}</TableCell>
                    <TableCell className="hidden sm:table-cell font-mono text-xs font-medium text-muted-foreground">
                      {row.sku}
                    </TableCell>
                    <TableCell className="hidden lg:table-cell text-right tabular-nums text-sm">
                      {row.costGhs == null ? '—' : formatGhs(row.costGhs)}
                    </TableCell>
                    <TableCell className="hidden lg:table-cell text-right tabular-nums text-sm">
                      {row.priceGhs == null ? '—' : formatGhs(row.priceGhs)}
                    </TableCell>
                    <TableCell className="hidden lg:table-cell text-right tabular-nums text-sm">
                      {(() => {
                        if (row.costGhs == null || row.priceGhs == null || row.priceGhs <= 0) {
                          return <span className="text-muted-foreground">—</span>
                        }
                        const pct = ((row.priceGhs - row.costGhs) / row.priceGhs) * 100
                        const cls =
                          pct >= 50
                            ? 'text-emerald-600'
                            : pct >= 25
                              ? 'text-amber-600'
                              : 'text-destructive'
                        return <span className={cls}>{Math.round(pct * 10) / 10}%</span>
                      })()}
                    </TableCell>
                    <TableCell>
                      <div className="min-w-[150px]">
                        <div className="flex items-center justify-between">
                          <span
                            className={`text-sm font-semibold tabular-nums ${
                              row.health === 'ok'
                                ? 'text-emerald-600'
                                : row.health === 'low'
                                  ? 'text-amber-600'
                                  : 'text-destructive'
                            }`}
                          >
                            {row.onHand}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {row.safetyStock > 0 ? `/${row.safetyStock}` : ''}
                          </span>
                        </div>
                        <div className="mt-2 h-1.5 w-full rounded-full bg-muted">
                          {(() => {
                            const denom =
                              row.safetyStock > 0 ? row.safetyStock : Math.max(1, row.onHand)
                            const pct = Math.min(100, Math.round((row.onHand / denom) * 100))
                            const barClass =
                              row.health === 'ok'
                                ? 'bg-emerald-600'
                                : row.health === 'low'
                                  ? 'bg-amber-600'
                                  : 'bg-destructive'
                            return (
                              <div
                                className={`h-1.5 rounded-full ${barClass}`}
                                style={{ width: `${pct}%` }}
                              />
                            )
                          })()}
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="hidden md:table-cell text-center tabular-nums text-sm text-muted-foreground">
                      {row.safetyStock}
                    </TableCell>
                    <TableCell className="hidden md:table-cell text-right tabular-nums text-sm text-muted-foreground">
                      {row.dailyDemand > 0 ? `${Math.round(row.dailyDemand * 10) / 10}/day` : '—'}
                    </TableCell>
                    <TableCell className="hidden md:table-cell text-right tabular-nums text-sm">
                      {row.daysCover === null ? (
                        <span className="text-muted-foreground">—</span>
                      ) : (
                        <span className={row.daysCover <= 10 ? 'text-amber-600' : 'text-emerald-600'}>
                          {row.daysCover}d
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      {row.health === 'ok' ? (
                        <Badge className="bg-emerald-600/10 text-emerald-700 hover:bg-emerald-600/10 dark:text-emerald-400">
                          OK
                        </Badge>
                      ) : row.health === 'low' ? (
                        <Badge className="bg-rose-600/10 text-rose-700 hover:bg-rose-600/10 dark:text-rose-400">
                          Low Stock
                        </Badge>
                      ) : (
                        <Badge variant="destructive">Critical</Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="inline-flex items-center justify-end gap-0.5">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8"
                          onClick={() => openEdit(row)}
                          aria-label={`Edit ${row.sku}`}
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                        {canDelete ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-destructive hover:text-destructive"
                            onClick={() => setDeleteRow(row)}
                            aria-label={`Delete ${row.sku}`}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        ) : null}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            </div>
          )}
        </Card>
      </div>

      <Dialog
        open={editOpen}
        onOpenChange={(open) => {
          setEditOpen(open)
          if (!open) setEditWarehouseMode('select')
        }}
      >
        <DialogContent className="max-h-[min(90vh,44rem)] overflow-y-auto sm:max-w-lg">
          <form onSubmit={handleEditSubmit}>
            <DialogHeader>
              <DialogTitle>Edit inventory line</DialogTitle>
              <DialogDescription>
                Update SKU, product, warehouse, pricing, stock levels, in-transit value, and manual
                daily demand. Margin, days left, and status are recalculated after save.
              </DialogDescription>
            </DialogHeader>
            {editRow ? (
              <div className="grid gap-4 py-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="edit-sku">SKU</Label>
                    <Input
                      id="edit-sku"
                      className="font-mono text-sm"
                      value={editForm.sku}
                      onChange={(e) => setEditForm((f) => ({ ...f, sku: e.target.value }))}
                      autoComplete="off"
                    />
                    {editSkuDuplicate ? (
                      <p className="text-xs text-amber-700 dark:text-amber-300">
                        Another line already uses this SKU (case-insensitive). Change it before
                        saving.
                      </p>
                    ) : (
                      <p className="text-xs text-muted-foreground">Saved in uppercase.</p>
                    )}
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="edit-wh">Warehouse</Label>
                    {editWarehouseMode === 'custom' ? (
                      <Input
                        id="edit-wh"
                        value={editForm.warehouse}
                        onChange={(e) =>
                          setEditForm((f) => ({ ...f, warehouse: e.target.value }))
                        }
                        placeholder="Warehouse name"
                      />
                    ) : (
                      <Select
                        value={
                          warehouseOptions.includes(editForm.warehouse)
                            ? editForm.warehouse
                            : undefined
                        }
                        onValueChange={(v) => {
                          if (v === DTC_EDIT_WH_CUSTOM) {
                            setEditWarehouseMode('custom')
                            setEditForm((f) => ({ ...f, warehouse: '' }))
                            return
                          }
                          setEditForm((f) => ({ ...f, warehouse: v }))
                        }}
                      >
                        <SelectTrigger id="edit-wh">
                          <SelectValue placeholder="Select warehouse" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={DTC_EDIT_WH_CUSTOM}>Other (type name)…</SelectItem>
                          {warehouseOptions.map((w) => (
                            <SelectItem key={w} value={w}>
                              {w}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </div>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-name">Product name</Label>
                  <Input
                    id="edit-name"
                    value={editForm.name}
                    onChange={(e) =>
                      setEditForm((f) => ({ ...f, name: e.target.value }))
                    }
                  />
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="edit-cost">Cost (GHS)</Label>
                    <Input
                      id="edit-cost"
                      inputMode="decimal"
                      value={editForm.costGhs}
                      onChange={(e) =>
                        setEditForm((f) => ({ ...f, costGhs: e.target.value }))
                      }
                      placeholder="Optional"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="edit-price">Price (GHS)</Label>
                    <Input
                      id="edit-price"
                      inputMode="decimal"
                      value={editForm.priceGhs}
                      onChange={(e) =>
                        setEditForm((f) => ({ ...f, priceGhs: e.target.value }))
                      }
                      placeholder="Optional"
                    />
                  </div>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="edit-on">On hand (units)</Label>
                    <Input
                      id="edit-on"
                      inputMode="numeric"
                      value={editForm.onHand}
                      onChange={(e) =>
                        setEditForm((f) => ({ ...f, onHand: e.target.value }))
                      }
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="edit-safe">Safety stock (reorder threshold)</Label>
                    <Input
                      id="edit-safe"
                      inputMode="numeric"
                      value={editForm.safetyStock}
                      onChange={(e) =>
                        setEditForm((f) => ({ ...f, safetyStock: e.target.value }))
                      }
                    />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-transit">In transit (GHS)</Label>
                  <Input
                    id="edit-transit"
                    inputMode="decimal"
                    value={editForm.inTransitValue}
                    onChange={(e) =>
                      setEditForm((f) => ({
                        ...f,
                        inTransitValue: e.target.value,
                      }))
                    }
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-velocity">Manual daily demand (units/day)</Label>
                  <Input
                    id="edit-velocity"
                    inputMode="decimal"
                    value={editForm.dailyDemand}
                    onChange={(e) =>
                      setEditForm((f) => ({ ...f, dailyDemand: e.target.value }))
                    }
                    placeholder="0 = use order history only when available"
                  />
                  <p className="text-xs text-muted-foreground">
                    When recent DTC orders exist for this SKU, velocity on the grid prefers order data;
                    otherwise this value drives &quot;Days left&quot;. Leave blank or 0 to clear the
                    manual override.
                  </p>
                </div>
              </div>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setEditOpen(false)}>
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={editing || !editRow || editSkuDuplicate}
              >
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

      <AlertDialog
        open={deleteRow != null}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteRow(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this product?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteRow
                ? `Permanently remove ${deleteRow.sku} (${deleteRow.name}) from DTC inventory. This cannot be undone.`
                : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={(e) => {
                e.preventDefault()
                void confirmDelete()
              }}
            >
              {deleting ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Deleting
                </>
              ) : (
                'Delete'
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
