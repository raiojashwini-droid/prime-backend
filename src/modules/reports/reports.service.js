const prisma = require('../../config/prisma');
const { getDriverLedgerBalanceMap } = require('../accounting/ledgerBalance.helper');

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function getDateBounds(dateRange = 'YTD', now = new Date()) {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const d = now.getUTCDate();
  const key = String(dateRange || 'YTD');

  if (key === 'This-Month' || key === 'This Month') {
    return {
      start: new Date(Date.UTC(y, m, 1, 0, 0, 0, 0)),
      end: new Date(Date.UTC(y, m + 1, 0, 23, 59, 59, 999)),
      chartYear: y,
      label: `This Month (${MONTH_NAMES[m]} ${y})`
    };
  }

  if (key === 'Last-30' || key === 'Last 30 Days') {
    const end = new Date(Date.UTC(y, m, d, 23, 59, 59, 999));
    const start = new Date(Date.UTC(y, m, d - 29, 0, 0, 0, 0));
    return { start, end, chartYear: y, label: 'Last 30 Days' };
  }

  if (key === 'This-Quarter' || key === 'This Quarter') {
    const qIdx = Math.floor(m / 3);
    return {
      start: new Date(Date.UTC(y, qIdx * 3, 1, 0, 0, 0, 0)),
      end: new Date(Date.UTC(y, qIdx * 3 + 3, 0, 23, 59, 59, 999)),
      chartYear: y,
      label: `Current Quarter (Q${qIdx + 1} ${y})`
    };
  }

  if (key === 'Q1-2025' || key === 'Q1') {
    return {
      start: new Date(Date.UTC(y, 0, 1, 0, 0, 0, 0)),
      end: new Date(Date.UTC(y, 3, 0, 23, 59, 59, 999)),
      chartYear: y,
      label: `Q1 ${y}`
    };
  }

  if (key === 'Q2-2025' || key === 'Q2') {
    return {
      start: new Date(Date.UTC(y, 3, 1, 0, 0, 0, 0)),
      end: new Date(Date.UTC(y, 6, 0, 23, 59, 59, 999)),
      chartYear: y,
      label: `Q2 ${y}`
    };
  }

  if (key === 'Last-Year' || key === 'Full-2024') {
    const prevY = y - 1;
    return {
      start: new Date(Date.UTC(prevY, 0, 1, 0, 0, 0, 0)),
      end: new Date(Date.UTC(prevY, 11, 31, 23, 59, 59, 999)),
      chartYear: prevY,
      label: `Full Year ${prevY}`
    };
  }

  if (key === 'All-Time' || key === 'All Time') {
    return {
      start: new Date(Date.UTC(2000, 0, 1, 0, 0, 0, 0)),
      end: new Date(Date.UTC(y, 11, 31, 23, 59, 59, 999)),
      chartYear: y,
      label: 'All Time'
    };
  }

  // Default: Year to Date
  return {
    start: new Date(Date.UTC(y, 0, 1, 0, 0, 0, 0)),
    end: new Date(Date.UTC(y, m, d, 23, 59, 59, 999)),
    chartYear: y,
    label: `Year to Date (${y})`
  };
}

function inRange(dateVal, start, end) {
  if (!dateVal) return false;
  const t = new Date(dateVal).getTime();
  return !isNaN(t) && t >= start.getTime() && t <= end.getTime();
}

function parseVehicleFilterId(vehicleId) {
  if (!vehicleId || vehicleId === 'All') return null;
  if (String(vehicleId).startsWith('VEH-')) {
    const parsed = parseInt(String(vehicleId).replace(/[^0-9]/g, ''), 10);
    return isNaN(parsed) ? null : parsed;
  }
  const num = Number(vehicleId);
  return isNaN(num) ? null : num;
}

function parseNetDays(termsStr, fallbackDays = 30) {
  if (!termsStr) return fallbackDays;
  const match = String(termsStr).match(/\d+/);
  return match ? Number(match[0]) : fallbackDays;
}

function getAgingBucket(daysPastDue) {
  if (daysPastDue <= 30) return 'Current (0-30 Days)';
  if (daysPastDue <= 60) return '31-60 Days';
  if (daysPastDue <= 90) return '61-90 Days';
  return '90+ Days Past Due';
}

function formatCategoryName(cat) {
  if (!cat) return 'Other';
  return String(cat).replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

async function getReportsData({ dateRange = 'YTD', vehicleId = 'All' } = {}) {
  const now = new Date();
  const bounds = getDateBounds(dateRange, now);
  const selectedVehId = parseVehicleFilterId(vehicleId);
  const isVehFiltered = selectedVehId !== null;

  // Fetch all authoritative DB tables in parallel
  const [
    dbVehicles,
    dbDrivers,
    dbRentals,
    dbLedger,
    dbExpenses,
    dbInvoices,
    dbMaintenance,
    dbTolls,
    dbDocuments,
    dbVendors
  ] = await Promise.all([
    prisma.vehicles.findMany({ where: { archived_at: null }, orderBy: { id: 'asc' } }),
    prisma.drivers.findMany({ where: { archived_at: null }, orderBy: { id: 'asc' } }),
    prisma.rentals.findMany({ orderBy: { id: 'desc' } }),
    prisma.ledger_entries.findMany({ orderBy: { entry_date: 'desc' } }),
    prisma.expenses.findMany({ orderBy: { expense_date: 'desc' } }),
    prisma.invoices.findMany({ orderBy: { due_date: 'asc' } }).catch(() => []),
    prisma.maintenance_records.findMany({ orderBy: { service_date: 'desc' } }).catch(() => []),
    prisma.tolls_tickets.findMany({ orderBy: { violation_date: 'desc' } }).catch(() => []),
    prisma.documents.findMany({ orderBy: { created_at: 'desc' } }).catch(() => []),
    prisma.vendors.findMany({ orderBy: { name: 'asc' } }).catch(() => [])
  ]);

  const vehicleMap = new Map(dbVehicles.map((v) => [Number(v.id), v]));
  const driverMap = new Map(dbDrivers.map((d) => [Number(d.id), d]));
  const vendorMap = new Map(dbVendors.map((v) => [Number(v.id), v]));
  const rentalMap = new Map(dbRentals.map((r) => [Number(r.id), r]));

  // Vehicle dropdown list (all non-archived vehicles)
  const vehicleOptions = dbVehicles.map((v) => ({
    id: Number(v.id),
    label: `${v.year ? `${v.year} ` : ''}${v.make} ${v.model} (${v.plate})`,
    plate: v.plate
  }));

  // Scoped datasets
  const scopedVehicles = isVehFiltered
    ? dbVehicles.filter((v) => Number(v.id) === selectedVehId)
    : dbVehicles;

  const scopedRentals = isVehFiltered
    ? dbRentals.filter((r) => Number(r.vehicle_id) === selectedVehId)
    : dbRentals;
  const scopedRentalIds = new Set(scopedRentals.map((r) => Number(r.id)));

  // Active charges (Revenue) excluding reversed
  const activeCharges = dbLedger.filter((l) => {
    if (l.entry_type !== 'charge') return false;
    const st = (l.status || '').toLowerCase();
    if (st === 'reversed' || st === 'reversed & offset') return false;
    if (isVehFiltered) return l.rental_id && scopedRentalIds.has(Number(l.rental_id));
    return true;
  });

  // Active expenses excluding rejected
  const activeExpenses = dbExpenses.filter((e) => {
    if ((e.status || '').toLowerCase() === 'rejected') return false;
    if (isVehFiltered) {
      return Number(e.vehicle_id) === selectedVehId || (e.rental_id && scopedRentalIds.has(Number(e.rental_id)));
    }
    return true;
  });

  const chargesInRange = activeCharges.filter((c) => inRange(c.entry_date, bounds.start, bounds.end));
  const expensesInRange = activeExpenses.filter((e) => inRange(e.expense_date, bounds.start, bounds.end));

  // Core KPIs
  const totalVehicles = scopedVehicles.length;
  const activeRentalsList = scopedRentals.filter((r) => r.status === 'active' || r.status === 'renewed');
  const activeRentalsCount = activeRentalsList.length;
  const availableVehiclesCount = scopedVehicles.filter((v) => v.status === 'available').length;
  const maintenanceVehiclesCount = scopedVehicles.filter((v) => v.status === 'maintenance').length;
  const utilizationRate = totalVehicles > 0 ? Math.min(100, Math.round((activeRentalsCount / totalVehicles) * 100)) : 0;

  const totalRevenue = Math.round(chargesInRange.reduce((s, c) => s + Number(c.amount || 0), 0));
  const totalExpenses = Math.round(expensesInRange.reduce((s, e) => s + Number(e.amount || 0), 0));
  const netProfit = totalRevenue - totalExpenses;
  const operatingMargin = totalRevenue > 0 ? ((netProfit / totalRevenue) * 100).toFixed(1) : '0.0';

  // Split P&L revenue cleanly between Toll/Violation re-charges vs Rental/Other charges
  const tollRevenue = Math.round(
    chargesInRange
      .filter((c) => {
        const cat = (c.category || '').toLowerCase();
        return cat.includes('toll') || cat.includes('violation') || cat.includes('ticket');
      })
      .reduce((s, c) => s + Number(c.amount || 0), 0)
  );
  const rentalAndOtherRevenue = totalRevenue - tollRevenue;

  const MAINT_CATS = new Set(['repairs', 'oil_change', 'tires', 'towing']);
  const maintenanceExpensesTotal = Math.round(
    expensesInRange
      .filter((e) => MAINT_CATS.has(e.category))
      .reduce((s, e) => s + Number(e.amount || 0), 0)
  );
  const operationsExpensesTotal = totalExpenses - maintenanceExpensesTotal;

  // Balance Sheet Real DB Calculations
  const fleetBookValue = Math.round(scopedVehicles.reduce((s, v) => s + Number(v.purchase_price || 0), 0));

  const collectedPayments = Math.round(
    dbLedger
      .filter((l) => l.entry_type === 'payment' && (!isVehFiltered || (l.rental_id && scopedRentalIds.has(Number(l.rental_id)))))
      .reduce((s, l) => s + Number(l.amount || 0), 0)
  );
  const heldDepositsLedger = Math.round(
    dbLedger
      .filter((l) => l.entry_type === 'deposit' && !String(l.status || '').toLowerCase().includes('refund') && !String(l.status || '').toLowerCase().includes('release'))
      .reduce((s, l) => s + Number(l.amount || 0), 0)
  );
  const refundsOut = Math.round(
    dbLedger
      .filter((l) => l.entry_type === 'refund')
      .reduce((s, l) => s + Number(l.amount || 0), 0)
  );
  const paidExpensesTotal = Math.round(
    activeExpenses
      .filter((e) => (e.status || '').toLowerCase() === 'paid')
      .reduce((s, e) => s + Number(e.amount || 0), 0)
  );
  const netCashOperating = collectedPayments + heldDepositsLedger - refundsOut - paidExpensesTotal;

  const depositEscrowLiability = heldDepositsLedger > 0
    ? heldDepositsLedger
    : Math.round(dbDrivers.reduce((s, d) => s + Number(d.deposit_held || 0), 0));

  // Accounts Receivable & Accounts Payable
  const openInvoices = dbInvoices.filter((inv) => {
    const st = (inv.status || '').toLowerCase();
    if (['paid', 'cancelled', 'void'].includes(st)) return false;
    if (Number(inv.balance || 0) <= 0) return false;
    if (isVehFiltered) return inv.rental_id && scopedRentalIds.has(Number(inv.rental_id));
    return true;
  });

  const scopedDriverIds = isVehFiltered
    ? new Set(scopedRentals.map((r) => Number(r.driver_id)))
    : new Set(dbDrivers.map((d) => Number(d.id)));

  const ledgerBalanceMap = await getDriverLedgerBalanceMap(dbDrivers.map((d) => Number(d.id)));
  const driversWithAR = dbDrivers.filter((d) => scopedDriverIds.has(Number(d.id)) && (ledgerBalanceMap.get(Number(d.id))?.netBalance ?? 0) > 0);
  const driverAR = Math.round(driversWithAR.reduce((s, d) => s + (ledgerBalanceMap.get(Number(d.id))?.netBalance ?? 0), 0));
  const invoicesAR = Math.round(openInvoices.reduce((s, i) => s + Number(i.balance || 0), 0));
  const realAR = openInvoices.length > 0 ? Math.max(invoicesAR, driverAR) : driverAR;

  const unpaidPayables = activeExpenses.filter((e) => {
    const st = (e.status || '').toLowerCase();
    return st === 'pending' || st === 'approved';
  });
  const realAP = Math.round(unpaidPayables.reduce((s, e) => s + Number(e.amount || 0), 0));

  // 1. Real Monthly Revenue & Expense SQL Aggregation (Jan-Dec of chartYear)
  const monthRevBuckets = Array(12).fill(0);
  const monthExpBuckets = Array(12).fill(0);

  activeCharges.forEach((c) => {
    if (!c.entry_date) return;
    const dt = new Date(c.entry_date);
    if (!isNaN(dt.getTime()) && dt.getUTCFullYear() === bounds.chartYear) {
      monthRevBuckets[dt.getUTCMonth()] += Number(c.amount || 0);
    }
  });

  activeExpenses.forEach((e) => {
    if (!e.expense_date) return;
    const dt = new Date(e.expense_date);
    if (!isNaN(dt.getTime()) && dt.getUTCFullYear() === bounds.chartYear) {
      monthExpBuckets[dt.getUTCMonth()] += Number(e.amount || 0);
    }
  });

  const monthlyReportData = MONTH_NAMES.map((month, idx) => {
    const rev = Math.round(monthRevBuckets[idx]);
    const exp = Math.round(monthExpBuckets[idx]);
    return {
      month,
      revenue: rev,
      expense: exp,
      profit: rev - exp
    };
  });

  // 2. Real Vehicle Profitability Data (from ledger charges, expenses & maintenance_records)
  const profitabilityData = scopedVehicles.map((v) => {
    const vId = Number(v.id);
    const vRentalIds = new Set(dbRentals.filter((r) => Number(r.vehicle_id) === vId).map((r) => Number(r.id)));

    const vRev = Math.round(
      chargesInRange
        .filter((c) => c.rental_id && vRentalIds.has(Number(c.rental_id)))
        .reduce((s, c) => s + Number(c.amount || 0), 0)
    );

    const vExpTotal = Math.round(
      expensesInRange
        .filter((e) => Number(e.vehicle_id) === vId || (e.rental_id && vRentalIds.has(Number(e.rental_id))))
        .reduce((s, e) => s + Number(e.amount || 0), 0)
    );

    const vMaintRecordsTotal = Math.round(
      dbMaintenance
        .filter((m) => Number(m.vehicle_id) === vId && (m.status || '').toLowerCase() !== 'cancelled' && inRange(m.service_date, bounds.start, bounds.end))
        .reduce((s, m) => s + Number(m.cost || 0), 0)
    );

    // Avoid double-counting: show direct maintenance_records cost or maintenance-category expenses
    const vMaintExpenseCat = Math.round(
      expensesInRange
        .filter((e) => Number(e.vehicle_id) === vId && MAINT_CATS.has(e.category))
        .reduce((s, e) => s + Number(e.amount || 0), 0)
    );
    const vMaint = Math.max(vMaintRecordsTotal, vMaintExpenseCat);
    const totalVehicleCost = Math.max(vExpTotal, vMaintRecordsTotal);
    const vNetProfit = vRev - totalVehicleCost;

    // Actual overlapping rental days in date range
    let rentalDays = 0;
    dbRentals
      .filter((r) => Number(r.vehicle_id) === vId && r.status !== 'draft' && r.status !== 'awaiting_signature')
      .forEach((r) => {
        if (!r.start_date) return;
        const rStart = Math.max(new Date(r.start_date).getTime(), bounds.start.getTime());
        const rEnd = Math.min(r.end_date ? new Date(r.end_date).getTime() : bounds.end.getTime(), bounds.end.getTime());
        if (rEnd >= rStart) {
          rentalDays += Math.max(1, Math.ceil((rEnd - rStart) / 86400000));
        }
      });

    const revPac = rentalDays > 0 ? (vRev / rentalDays).toFixed(2) : '0.00';

    return {
      id: `VEH-${String(vId).padStart(3, '0')}`,
      rawId: vId,
      name: `${v.year ? `${v.year} ` : ''}${v.make} ${v.model}`.trim(),
      plate: v.plate,
      revenue: vRev,
      maintenance: vMaint,
      totalExpenses: totalVehicleCost,
      netProfit: vNetProfit,
      roi: vRev > 0 ? Math.round((vNetProfit / vRev) * 100) : 0,
      rentalDays,
      revPac,
      status: v.status || 'available'
    };
  });

  // 3. Real Expense Donut Chart Data
  const catTotals = {};
  expensesInRange.forEach((e) => {
    const label = formatCategoryName(e.category);
    catTotals[label] = (catTotals[label] || 0) + Number(e.amount || 0);
  });
  const DONUT_COLORS = ['#075EE8', '#38BDF8', '#6366F1', '#F59E0B', '#10B981', '#EC4899', '#8B5CF6', '#14B8A6'];
  const expenseDonutData = Object.keys(catTotals).map((cat, idx) => ({
    name: cat,
    value: Math.round(catTotals[cat]),
    color: DONUT_COLORS[idx % DONUT_COLORS.length]
  }));

  // 4. Real Maintenance & Service Records (directly from maintenance_records table)
  const maintenanceReportData = dbMaintenance
    .filter((m) => {
      if (isVehFiltered && Number(m.vehicle_id) !== selectedVehId) return false;
      if (dateRange !== 'All-Time' && !inRange(m.service_date, bounds.start, bounds.end)) return false;
      return true;
    })
    .map((m) => {
      const v = vehicleMap.get(Number(m.vehicle_id));
      const ven = m.vendor_id ? vendorMap.get(Number(m.vendor_id)) : null;
      return {
        id: `MNT-${String(m.id).padStart(3, '0')}`,
        rawId: Number(m.id),
        vehicle: v ? `${v.make} ${v.model} (${v.plate})` : `Vehicle #${m.vehicle_id}`,
        plate: v?.plate || '',
        type: m.service_type || 'General Maintenance',
        description: m.description || '',
        completedDate: m.service_date ? new Date(m.service_date).toISOString().split('T')[0] : '',
        nextServiceDate: m.next_service_date ? new Date(m.next_service_date).toISOString().split('T')[0] : '',
        odometer: Number(m.odometer || 0),
        nextServiceOdometer: m.next_service_odometer ? Number(m.next_service_odometer) : null,
        shop: ven?.name || 'Unassigned Vendor',
        total: Math.round(Number(m.cost || 0)),
        status: m.status === 'in_progress'
          ? 'In Progress'
          : (m.status ? m.status.charAt(0).toUpperCase() + m.status.slice(1) : 'Scheduled')
      };
    });

  // 5. Real AR / AP Due-Date Aging Report
  const BUCKET_ORDER = ['Current (0-30 Days)', '31-60 Days', '61-90 Days', '90+ Days Past Due'];
  const agingMap = {
    'Current (0-30 Days)': { receivables: 0, payables: 0 },
    '31-60 Days': { receivables: 0, payables: 0 },
    '61-90 Days': { receivables: 0, payables: 0 },
    '90+ Days Past Due': { receivables: 0, payables: 0 }
  };

  if (openInvoices.length > 0) {
    openInvoices.forEach((inv) => {
      const dueD = inv.due_date ? new Date(inv.due_date) : now;
      const daysPast = Math.floor((now.getTime() - dueD.getTime()) / 86400000);
      const bucket = getAgingBucket(daysPast);
      agingMap[bucket].receivables += Number(inv.balance || 0);
    });
  } else {
    // Use open real ledger driver balances aged by oldest open charge / open toll due_date / driver updated_at
    driversWithAR.forEach((d) => {
      const dId = Number(d.id);
      const dCharges = activeCharges.filter((c) => {
        if (Number(c.driver_id) === dId) return true;
        const r = c.rental_id ? rentalMap.get(Number(c.rental_id)) : null;
        return Boolean(r && Number(r.driver_id) === dId);
      });
      const dTollsDue = dbTolls.filter((t) => Number(t.driver_id) === dId && Number(t.balance || 0) > 0 && t.due_date);
      let refDate = d.updated_at || d.created_at || now;
      if (dTollsDue.length > 0) {
        refDate = dTollsDue[0].due_date;
      } else if (dCharges.length > 0) {
        refDate = dCharges[dCharges.length - 1].entry_date;
      }
      const daysPast = Math.floor((now.getTime() - new Date(refDate).getTime()) / 86400000);
      const bucket = getAgingBucket(daysPast);
      agingMap[bucket].receivables += Number(ledgerBalanceMap.get(dId)?.netBalance ?? 0);
    });
  }

  unpaidPayables.forEach((exp) => {
    const ven = exp.vendor_id ? vendorMap.get(Number(exp.vendor_id)) : null;
    const netDays = parseNetDays(ven?.terms, 30);
    const expTime = exp.expense_date ? new Date(exp.expense_date).getTime() : now.getTime();
    const dueTime = expTime + netDays * 86400000;
    const daysPastDue = Math.floor((now.getTime() - dueTime) / 86400000);
    const bucket = getAgingBucket(daysPastDue);
    agingMap[bucket].payables += Number(exp.amount || 0);
  });

  const arAgingData = BUCKET_ORDER.map((period) => ({
    period,
    receivables: Math.round(agingMap[period].receivables),
    payables: Math.round(agingMap[period].payables)
  }));

  // 6. Real Driver Statements (zero fake || 1000 deposit)
  const driverStatementsData = dbDrivers
    .filter((d) => scopedDriverIds.has(Number(d.id)))
    .map((d) => {
      const dId = Number(d.id);
      const dRental = dbRentals.find((r) => Number(r.driver_id) === dId && (r.status === 'active' || r.status === 'renewed'))
        || dbRentals.find((r) => Number(r.driver_id) === dId);
      const v = dRental ? vehicleMap.get(Number(dRental.vehicle_id)) : null;
      const balEntry = ledgerBalanceMap.get(dId) || { charges: 0, payments: 0, netBalance: 0 };

      return {
        id: `DRV-${String(dId).padStart(3, '0')}`,
        rawId: dId,
        name: `${d.first_name || ''} ${d.last_name || ''}`.trim(),
        contract: dRental ? dRental.contract_no : 'No Active Lease',
        vehicle: v ? `${v.make} ${v.model} (${v.plate})` : 'Unassigned',
        weeklyRate: dRental ? Math.round(Number(dRental.weekly_rate || 0)) : 0,
        totalCharged: Math.round(balEntry.charges),
        totalPaid: Math.round(balEntry.payments),
        outstandingBalance: Math.round(balEntry.netBalance),
        depositBalance: Math.round(Number(d.deposit_held || 0)),
        status: d.status === 'active' ? 'Active' : (d.status || 'Inactive')
      };
    });

  // 7. Real Tolls & Violations Reconciliation (directly from tolls_tickets grouped by authority)
  const scopedTolls = dbTolls.filter((t) => {
    if (isVehFiltered && Number(t.vehicle_id) !== selectedVehId) return false;
    if (dateRange !== 'All-Time' && !inRange(t.violation_date, bounds.start, bounds.end)) return false;
    return true;
  });

  const tollAuthorityMap = new Map();
  scopedTolls.forEach((t) => {
    const auth = t.issuing_authority || 'Municipal Authority';
    if (!tollAuthorityMap.has(auth)) {
      tollAuthorityMap.set(auth, {
        authority: auth,
        citations: 0,
        incurredAmount: 0,
        driverChargedTotal: 0,
        recoveredFromDrivers: 0,
        adminFeesCollected: 0,
        outstandingBalance: 0,
        statuses: new Set()
      });
    }
    const entry = tollAuthorityMap.get(auth);
    const fineAmt = Number(t.amount || 0);
    const adminFee = Number(t.admin_fee || 0);
    const driverChg = t.driver_charge !== null && t.driver_charge !== undefined ? Number(t.driver_charge) : fineAmt + adminFee;
    const bal = t.balance !== null && t.balance !== undefined ? Number(t.balance) : (t.status === 'paid' ? 0 : driverChg);
    const recovered = Math.max(0, driverChg - bal);

    entry.citations += 1;
    entry.incurredAmount += fineAmt;
    entry.driverChargedTotal += driverChg;
    entry.recoveredFromDrivers += recovered;
    entry.adminFeesCollected += adminFee;
    entry.outstandingBalance += bal;
    if (t.status) entry.statuses.add(t.status);
  });

  const tollsSummaryData = Array.from(tollAuthorityMap.values()).map((e) => ({
    authority: e.authority,
    citations: e.citations,
    incurredAmount: Number(e.incurredAmount.toFixed(2)),
    recoveredFromDrivers: Number(e.recoveredFromDrivers.toFixed(2)),
    adminFeesCollected: Number(e.adminFeesCollected.toFixed(2)),
    outstandingBalance: Number(e.outstandingBalance.toFixed(2)),
    status: e.outstandingBalance > 0 ? (e.statuses.has('disputed') ? 'Disputed / Open' : 'Balance Due') : 'Settled'
  }));

  // 8. Real Document Expiration Schedule
  const documentExpiryData = dbDocuments
    .filter((doc) => !isVehFiltered || !doc.vehicle_id || Number(doc.vehicle_id) === selectedVehId)
    .map((doc) => {
      const expDate = doc.expiry_date ? new Date(doc.expiry_date) : null;
      const daysRemaining = expDate ? Math.ceil((expDate.getTime() - now.getTime()) / 86400000) : null;
      const v = doc.vehicle_id ? vehicleMap.get(Number(doc.vehicle_id)) : null;
      const d = doc.driver_id ? driverMap.get(Number(doc.driver_id)) : null;
      const entityName = v
        ? `${v.make} ${v.model} (${v.plate})`
        : d
          ? `${d.first_name} ${d.last_name}`
          : 'Fleet Wide';

      return {
        id: Number(doc.id),
        title: doc.title || 'Untitled Document',
        identifier: `DOC-${String(doc.id).padStart(3, '0')}`,
        category: formatCategoryName(doc.document_type),
        entityName,
        expiryDate: expDate ? expDate.toISOString().split('T')[0] : 'Permanent',
        daysRemaining: daysRemaining === null ? null : Math.max(0, daysRemaining)
      };
    });

  // 9. Real Lease Contract Expiration Pipeline (zero fake || 1000 deposit)
  const contractExpiryData = scopedRentals.map((r) => {
    const v = vehicleMap.get(Number(r.vehicle_id));
    const d = driverMap.get(Number(r.driver_id));
    const end = r.end_date ? new Date(r.end_date) : null;
    const daysRemaining = end ? Math.ceil((end.getTime() - now.getTime()) / 86400000) : null;

    return {
      contractId: r.contract_no || `RNT-${r.id}`,
      customer: d ? `${d.first_name} ${d.last_name}`.trim() : `Driver #${r.driver_id}`,
      vehicle: v ? `${v.make} ${v.model} (${v.plate})` : `Vehicle #${r.vehicle_id}`,
      weeklyRate: Math.round(Number(r.weekly_rate || 0)),
      expiryDate: r.end_date ? new Date(r.end_date).toISOString().split('T')[0] : '',
      daysRemaining: daysRemaining === null ? 0 : Math.max(0, daysRemaining),
      depositHeld: Math.round(Number(r.deposit_amount || 0)),
      renewalStatus: r.status ? (r.status.charAt(0).toUpperCase() + r.status.slice(1)) : 'Active'
    };
  });

  // 10. Real Vendor Spending Ledger
  const vendorSpendingData = dbVendors.map((v) => {
    const vId = Number(v.id);
    const vPayables = expensesInRange.filter((e) => Number(e.vendor_id) === vId);
    const totalSpend = Math.round(vPayables.reduce((s, p) => s + Number(p.amount || 0), 0));

    return {
      vendor: v.name,
      category: formatCategoryName(v.service_type || v.category),
      ytdSpend: totalSpend,
      invoiceCount: vPayables.length,
      paymentTerms: v.terms || 'Net 30',
      status: v.status === 'inactive' ? 'Inactive' : 'Active'
    };
  });

  return {
    dateRangeLabel: bounds.label,
    vehicleOptions,
    summary: {
      totalVehicles,
      activeRentals: activeRentalsCount,
      availableVehicles: availableVehiclesCount,
      maintenanceVehicles: maintenanceVehiclesCount,
      utilizationRate,
      totalRevenue,
      rentalAndOtherRevenue,
      tollRevenue,
      totalExpenses,
      maintenanceExpensesTotal,
      operationsExpensesTotal,
      netProfit,
      operatingMargin,
      realAR,
      realAP,
      fleetBookValue,
      netCashOperating,
      depositEscrowLiability
    },
    monthlyReportData,
    profitabilityData,
    expenseDonutData,
    maintenanceReportData,
    arAgingData,
    driverStatementsData,
    tollsSummaryData,
    documentExpiryData,
    contractExpiryData,
    vendorSpendingData
  };
}

module.exports = {
  getReportsData
};
