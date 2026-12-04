const prisma = require('../../config/prisma');
const notificationsService = require('../notifications/notifications.service');
const { getDriverLedgerBalanceMap } = require('../accounting/ledgerBalance.helper');

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function safeParseJson(val) {
  if (!val) return {};
  if (typeof val === 'object') return val;
  try {
    return JSON.parse(val);
  } catch {
    return {};
  }
}

function getVehicleCategory(v) {
  const meta = safeParseJson(v.financing_details);
  if (meta.type) return meta.type;
  const modelLower = (v.model || '').toLowerCase();
  const makeLower = (v.make || '').toLowerCase();
  if (modelLower.includes('suburban') || modelLower.includes('tahoe') || modelLower.includes('explorer') || modelLower.includes('suv')) return 'SUV';
  if (modelLower.includes('transit') || modelLower.includes('f-150') || modelLower.includes('truck') || modelLower.includes('cargo')) return 'Truck';
  if (makeLower.includes('tesla') || modelLower.includes('model 3') || modelLower.includes('ev') || modelLower.includes('electric')) return 'Electric';
  if (modelLower.includes('5 series') || modelLower.includes('s-class') || makeLower.includes('bmw') || makeLower.includes('mercedes')) return 'Luxury';
  return 'Sedan';
}

function getDateRangeBounds(dateRange = 'This Month', now = new Date()) {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const d = now.getUTCDate();

  if (dateRange === 'Last 30 Days') {
    const currentEnd = new Date(Date.UTC(y, m, d, 23, 59, 59, 999));
    const currentStart = new Date(Date.UTC(y, m, d - 29, 0, 0, 0, 0));
    const prevEnd = new Date(currentStart.getTime() - 1);
    const prevStart = new Date(Date.UTC(prevEnd.getUTCFullYear(), prevEnd.getUTCMonth(), prevEnd.getUTCDate() - 29, 0, 0, 0, 0));
    return {
      currentStart,
      currentEnd,
      prevStart,
      prevEnd,
      revLabel: 'Last 30D Revenue',
      expLabel: 'Last 30D Expenses',
      periodSuffix: 'vs prev 30d'
    };
  }

  if (dateRange === 'This Quarter' || dateRange === 'Current Quarter' || dateRange === 'Second Quarter (Q2)') {
    const qIdx = dateRange === 'Second Quarter (Q2)' ? 1 : Math.floor(m / 3);
    const currentStart = new Date(Date.UTC(y, qIdx * 3, 1, 0, 0, 0, 0));
    const currentEnd = new Date(Date.UTC(y, qIdx * 3 + 3, 0, 23, 59, 59, 999));
    const prevQYear = qIdx === 0 ? y - 1 : y;
    const prevQIdx = qIdx === 0 ? 3 : qIdx - 1;
    const prevStart = new Date(Date.UTC(prevQYear, prevQIdx * 3, 1, 0, 0, 0, 0));
    const prevEnd = new Date(Date.UTC(prevQYear, prevQIdx * 3 + 3, 0, 23, 59, 59, 999));
    return {
      currentStart,
      currentEnd,
      prevStart,
      prevEnd,
      revLabel: `Q${qIdx + 1} Revenue`,
      expLabel: `Q${qIdx + 1} Expenses`,
      periodSuffix: 'QoQ'
    };
  }

  if (String(dateRange).startsWith('Year to Date')) {
    const currentStart = new Date(Date.UTC(y, 0, 1, 0, 0, 0, 0));
    const currentEnd = new Date(Date.UTC(y, m, d, 23, 59, 59, 999));
    const prevStart = new Date(Date.UTC(y - 1, 0, 1, 0, 0, 0, 0));
    const prevEnd = new Date(Date.UTC(y - 1, m, d, 23, 59, 59, 999));
    return {
      currentStart,
      currentEnd,
      prevStart,
      prevEnd,
      revLabel: 'YTD Revenue',
      expLabel: 'YTD Expenses',
      periodSuffix: 'YoY'
    };
  }

  if (dateRange === 'All Time') {
    const currentStart = new Date(Date.UTC(2000, 0, 1, 0, 0, 0, 0));
    const currentEnd = new Date(Date.UTC(y, 11, 31, 23, 59, 59, 999));
    return {
      currentStart,
      currentEnd,
      prevStart: null,
      prevEnd: null,
      revLabel: 'Total Revenue',
      expLabel: 'Total Expenses',
      periodSuffix: 'All Time'
    };
  }

  // Default: 'This Month'
  const currentStart = new Date(Date.UTC(y, m, 1, 0, 0, 0, 0));
  const currentEnd = new Date(Date.UTC(y, m + 1, 0, 23, 59, 59, 999));
  const prevStart = new Date(Date.UTC(y, m - 1, 1, 0, 0, 0, 0));
  const prevEnd = new Date(Date.UTC(y, m, 0, 23, 59, 59, 999));
  return {
    currentStart,
    currentEnd,
    prevStart,
    prevEnd,
    revLabel: 'Monthly Revenue',
    expLabel: 'Monthly Expenses',
    periodSuffix: 'MoM'
  };
}

function calcPercentChange(current, previous, suffix = 'MoM') {
  if (suffix === 'All Time') return 'All time total';
  const cur = Number(current || 0);
  const prev = Number(previous || 0);
  if (prev === 0 && cur === 0) return `0% ${suffix}`;
  if (prev === 0) return `${cur > 0 ? '+' : '-'}100% ${suffix}`;
  const pct = ((cur - prev) / Math.abs(prev)) * 100;
  const rounded = Math.round(pct * 10) / 10;
  const sign = rounded > 0 ? '+' : '';
  return `${sign}${rounded}% ${suffix}`;
}

function inDateRange(dateVal, start, end) {
  if (!dateVal || !start || !end) return false;
  const t = new Date(dateVal).getTime();
  return !isNaN(t) && t >= start.getTime() && t <= end.getTime();
}

function formatShortDate(dateVal) {
  if (!dateVal) return '';
  const dt = new Date(dateVal);
  if (isNaN(dt.getTime())) return '';
  return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

async function getDashboardData({ dateRange = 'This Month', vehicleFilter, driverFilter, categoryFilter } = {}) {
  const now = new Date();
  const bounds = getDateRangeBounds(dateRange, now);
  const activeYear = now.getUTCFullYear();
  const currentMonthIdx = now.getUTCMonth();

  // 1. Live Database Queries across operational & financial tables
  const [
    fleetStatusGroup,
    alertsList,
    dbVehicles,
    allRentals,
    allDrivers,
    chargeEntries,
    expenseEntries,
    scheduledMaintenance,
    activePolicies,
    upcomingCompliance,
    expiringDocuments,
    targetSetting
  ] = await Promise.all([
    prisma.vehicles.groupBy({
      by: ['status'],
      _count: { id: true },
      where: { archived_at: null }
    }),
    notificationsService.getAlerts({ onlyUnresolved: true, sync: true }).catch(() => []),
    prisma.vehicles.findMany({
      where: { archived_at: null }
    }),
    prisma.rentals.findMany({
      select: {
        id: true,
        vehicle_id: true,
        driver_id: true,
        weekly_rate: true,
        contract_no: true,
        start_date: true,
        end_date: true,
        status: true
      }
    }),
    prisma.drivers.findMany({
      where: { archived_at: null },
      select: {
        id: true,
        first_name: true,
        last_name: true,
        balance: true,
        status: true,
        license_expiry: true
      }
    }),
    prisma.ledger_entries.findMany({
      where: {
        entry_type: 'charge',
        OR: [
          { status: null },
          { status: { notIn: ['Reversed', 'Reversed & Offset'] } }
        ]
      },
      select: {
        id: true,
        amount: true,
        entry_date: true,
        rental_id: true,
        driver_id: true
      }
    }),
    prisma.expenses.findMany({
      where: { status: { not: 'rejected' } },
      select: {
        id: true,
        amount: true,
        expense_date: true,
        vehicle_id: true,
        rental_id: true
      }
    }),
    prisma.maintenance_records.findMany({
      where: { status: { in: ['scheduled', 'in_progress'] } },
      select: {
        id: true,
        vehicle_id: true,
        service_type: true,
        service_date: true,
        next_service_date: true,
        status: true
      },
      orderBy: { service_date: 'asc' },
      take: 20
    }).catch(() => []),
    prisma.insurance_policies.findMany({
      where: { status: 'active' },
      select: {
        id: true,
        vehicle_id: true,
        policy_number: true,
        insurer_name: true,
        expiry_date: true
      },
      orderBy: { expiry_date: 'asc' },
      take: 20
    }).catch(() => []),
    prisma.compliance_records.findMany({
      select: {
        id: true,
        title: true,
        entity_name: true,
        category: true,
        expiry_date: true,
        status: true
      },
      orderBy: { expiry_date: 'asc' },
      take: 20
    }).catch(() => []),
    prisma.documents.findMany({
      where: { expiry_date: { not: null } },
      select: {
        id: true,
        title: true,
        document_type: true,
        vehicle_id: true,
        driver_id: true,
        expiry_date: true
      },
      orderBy: { expiry_date: 'asc' },
      take: 20
    }).catch(() => []),
    prisma.settings.findFirst({
      where: { setting_key: 'fleet_utilization_target' }
    }).catch(() => null)
  ]);

  const activeRentalsList = allRentals.filter((r) => r.status === 'active' || r.status === 'renewed');

  // 2. Multi-dimensional filtering across vehicle, driver, and category
  const isVehicleFiltered = Boolean(vehicleFilter && !vehicleFilter.startsWith('All'));
  const isDriverFiltered = Boolean(driverFilter && !driverFilter.startsWith('All'));
  const isCategoryFiltered = Boolean(categoryFilter && !categoryFilter.startsWith('All'));
  const isFiltered = isVehicleFiltered || isDriverFiltered || isCategoryFiltered;

  let filteredVehicles = dbVehicles;
  if (isVehicleFiltered) {
    const vNorm = vehicleFilter.toLowerCase();
    filteredVehicles = filteredVehicles.filter((v) =>
      `${v.make} ${v.model}`.toLowerCase().includes(vNorm) ||
      (v.plate && v.plate.toLowerCase() === vNorm)
    );
  }
  if (isCategoryFiltered) {
    filteredVehicles = filteredVehicles.filter((v) => getVehicleCategory(v) === categoryFilter);
  }
  if (isDriverFiltered) {
    const dNorm = driverFilter.toLowerCase();
    const matchedDriverIds = new Set(
      allDrivers
        .filter((d) => `${d.first_name} ${d.last_name}`.toLowerCase().includes(dNorm))
        .map((d) => Number(d.id))
    );
    const vIds = new Set(
      activeRentalsList
        .filter((r) => matchedDriverIds.has(Number(r.driver_id)))
        .map((r) => Number(r.vehicle_id))
    );
    filteredVehicles = filteredVehicles.filter((v) => vIds.has(Number(v.id)));
  }

  const filteredVehicleIds = new Set(filteredVehicles.map((v) => Number(v.id)));

  let filteredDriverIds = new Set(allDrivers.map((d) => Number(d.id)));
  if (isDriverFiltered) {
    const dNorm = driverFilter.toLowerCase();
    filteredDriverIds = new Set(
      allDrivers
        .filter((d) => `${d.first_name} ${d.last_name}`.toLowerCase().includes(dNorm))
        .map((d) => Number(d.id))
    );
  }

  const matchesScopeRental = (r) => {
    if ((isVehicleFiltered || isCategoryFiltered) && !filteredVehicleIds.has(Number(r.vehicle_id))) return false;
    if (isDriverFiltered && !filteredDriverIds.has(Number(r.driver_id))) return false;
    return true;
  };

  const filteredActiveRentals = activeRentalsList.filter(matchesScopeRental);
  const filteredAllRentals = allRentals.filter(matchesScopeRental);
  const filteredRentalIds = new Set(filteredAllRentals.map((r) => Number(r.id)));
  const rentalToVehicleMap = new Map(allRentals.map((r) => [Number(r.id), Number(r.vehicle_id)]));

  let filteredDrivers = allDrivers;
  if (isDriverFiltered) {
    filteredDrivers = filteredDrivers.filter((d) => filteredDriverIds.has(Number(d.id)));
  }
  if (isVehicleFiltered || isCategoryFiltered) {
    const scopedDriverIds = new Set(filteredActiveRentals.map((r) => Number(r.driver_id)));
    filteredDrivers = filteredDrivers.filter((d) => scopedDriverIds.has(Number(d.id)));
  }
  const activeDrivers = filteredDrivers.filter((d) => d.status === 'active');

  // 3. Dynamic fleet status distribution
  const statusCounts = {};
  if (isFiltered) {
    filteredVehicles.forEach((v) => {
      statusCounts[v.status] = (statusCounts[v.status] || 0) + 1;
    });
  } else {
    fleetStatusGroup.forEach((item) => {
      statusCounts[item.status] = item._count.id;
    });
  }

  const fleetStatusData = [
    { name: 'Available', value: statusCounts.available || 0, color: '#10B981' },
    { name: 'Reserved', value: statusCounts.reserved || 0, color: '#6366F1' },
    { name: 'Rented', value: statusCounts.rented || 0, color: '#075EE8' },
    { name: 'Maintenance', value: statusCounts.maintenance || 0, color: '#F97316' },
    { name: 'Unavailable', value: statusCounts.unavailable || 0, color: '#EF4444' },
    { name: 'Sold/Retired', value: statusCounts.sold_retired || 0, color: '#94A3B8' }
  ];

  // 4. Filter ledger charges & expenses to active scope (when filters applied)
  const scopedCharges = isFiltered
    ? chargeEntries.filter((c) =>
        (c.rental_id && filteredRentalIds.has(Number(c.rental_id))) ||
        (!isVehicleFiltered && !isCategoryFiltered && c.driver_id && filteredDriverIds.has(Number(c.driver_id)))
      )
    : chargeEntries;

  const scopedExpenses = isFiltered
    ? expenseEntries.filter((e) =>
        (e.vehicle_id && filteredVehicleIds.has(Number(e.vehicle_id))) ||
        (e.rental_id && filteredRentalIds.has(Number(e.rental_id)))
      )
    : expenseEntries;

  const sumChargesInRange = (start, end) => {
    if (!start || !end) return 0;
    return Math.round(
      scopedCharges
        .filter((c) => inDateRange(c.entry_date, start, end))
        .reduce((sum, c) => sum + Number(c.amount || 0), 0)
    );
  };

  const sumExpensesInRange = (start, end) => {
    if (!start || !end) return 0;
    return Math.round(
      scopedExpenses
        .filter((e) => inDateRange(e.expense_date, start, end))
        .reduce((sum, e) => sum + Number(e.amount || 0), 0)
    );
  };

  const monthlyRevenue = sumChargesInRange(bounds.currentStart, bounds.currentEnd);
  const prevRevenue = bounds.prevStart ? sumChargesInRange(bounds.prevStart, bounds.prevEnd) : 0;

  const monthlyExpenses = sumExpensesInRange(bounds.currentStart, bounds.currentEnd);
  const prevExpenses = bounds.prevStart ? sumExpensesInRange(bounds.prevStart, bounds.prevEnd) : 0;

  const netProfit = monthlyRevenue - monthlyExpenses;
  const prevNetProfit = prevRevenue - prevExpenses;

  // 5. Real KPI calculations & Period-over-Period comparison badges
  const totalVehicles = filteredVehicles.length;
  const activeRentals = filteredActiveRentals.length;
  const activeDriversCount = activeDrivers.length;
  const utilizationRate = totalVehicles > 0 ? Math.min(100, Math.round((activeRentals / totalVehicles) * 100)) : 0;

  // Previous-month fleet utilization for real MoM comparison
  const prevMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1, 0, 0, 0, 0));
  const prevMonthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0, 23, 59, 59, 999));
  const prevVehiclesCount = filteredVehicles.filter((v) => !v.created_at || new Date(v.created_at) <= prevMonthEnd).length;
  const prevActiveRentalsCount = filteredAllRentals.filter((r) => {
    if (r.status === 'draft' || r.status === 'awaiting_signature') return false;
    const s = r.start_date ? new Date(r.start_date) : null;
    const e = r.end_date ? new Date(r.end_date) : null;
    return s && s <= prevMonthEnd && (!e || e >= prevMonthStart);
  }).length;
  const prevUtilizationRate = prevVehiclesCount > 0 ? Math.min(100, Math.round((prevActiveRentalsCount / prevVehiclesCount) * 100)) : 0;
  const utilDiff = utilizationRate - prevUtilizationRate;
  const utilizationChange = `${utilDiff > 0 ? '+' : ''}${utilDiff}% MoM`;

  const vehiclesAddedInPeriod = filteredVehicles.filter((v) =>
    inDateRange(v.created_at, bounds.currentStart, bounds.currentEnd)
  ).length;

  const ledgerBalanceMap = await getDriverLedgerBalanceMap(filteredDrivers.map((d) => Number(d.id)));
  const dueDrivers = filteredDrivers.filter((d) => (ledgerBalanceMap.get(Number(d.id))?.netBalance ?? 0) > 0);
  const outstandingBalances = Math.round(
    dueDrivers.reduce((sum, d) => sum + (ledgerBalanceMap.get(Number(d.id))?.netBalance ?? 0), 0)
  );
  const accountsDueCount = dueDrivers.length;

  let resolvedTargetSetting = targetSetting;
  if (!resolvedTargetSetting) {
    resolvedTargetSetting = await prisma.settings.create({
      data: {
        setting_key: 'fleet_utilization_target',
        setting_value: '85',
        description: 'Target fleet utilization benchmark percentage'
      }
    }).catch(() => null);
  }
  const benchmarkTarget = resolvedTargetSetting?.setting_value
    ? Number(resolvedTargetSetting.setting_value) || 85
    : 85;

  const kpis = {
    totalVehicles,
    vehiclesChange: isFiltered
      ? `${totalVehicles} matching filter`
      : `+${vehiclesAddedInPeriod} added (${bounds.periodSuffix === 'All Time' ? 'all time' : dateRange.toLowerCase()})`,
    isVehiclesPositive: true,
    activeRentals,
    rentalsChange: `${utilizationRate}% leased`,
    isRentalsPositive: activeRentals > 0,
    activeDrivers: activeDriversCount,
    driversChange: `${activeDriversCount} active driver${activeDriversCount === 1 ? '' : 's'}`,
    monthlyRevenue,
    revLabel: bounds.revLabel,
    revenueChange: calcPercentChange(monthlyRevenue, prevRevenue, bounds.periodSuffix),
    isRevenuePositive: monthlyRevenue >= prevRevenue,
    monthlyExpenses,
    expLabel: bounds.expLabel,
    expensesChange: calcPercentChange(monthlyExpenses, prevExpenses, bounds.periodSuffix),
    isExpensesPositive: monthlyExpenses <= prevExpenses,
    netProfit,
    profitChange: calcPercentChange(netProfit, prevNetProfit, bounds.periodSuffix),
    isProfitPositive: netProfit >= 0,
    outstandingBalances,
    balancesChange: accountsDueCount > 0
      ? `${accountsDueCount} account${accountsDueCount === 1 ? '' : 's'} due`
      : 'All clear',
    isBalancesPositive: accountsDueCount === 0,
    utilizationRate,
    utilizationChange,
    isUtilizationPositive: utilDiff >= 0,
    inServiceCount: activeRentals,
    benchmarkTarget
  };

  // 6. Important Alerts mapping (live from MySQL alert_history & operational records)
  const formattedAlerts = (alertsList || []).slice(0, 10).map((a) => {
    const badgeMap = {
      overdue_payments: 'Balance Due',
      contract_ending: 'Expiring',
      unpaid_tolls_tickets: 'Unpaid',
      oil_change_due: 'Service Due',
      document_expiry: 'Expiring',
      unresolved_accidents: 'Claim Open',
      vehicles_awaiting_inspection: 'Inspection'
    };
    return {
      id: a.rawId || a.id,
      title: a.title,
      badge: badgeMap[a.eventType] || 'Alert',
      severity: a.severity === 'danger' ? 'danger' : a.severity === 'warning' ? 'warning' : 'info',
      message: a.message,
      targetTab: a.targetTab || 'dashboard'
    };
  });

  // 7. Real Upcoming Reminders from DB ONLY (Contracts, Maintenance/Oil Changes, Insurance/Compliance/Documents)
  const upcomingReminders = [];
  const vehicleById = new Map(dbVehicles.map((v) => [Number(v.id), v]));
  const reminderCutoffMax = new Date(now.getTime() + 90 * 86400000);

  for (const r of filteredActiveRentals) {
    if (!r.end_date) continue;
    const v = vehicleById.get(Number(r.vehicle_id));
    const endD = new Date(r.end_date);
    const daysLeft = Math.ceil((endD.getTime() - now.getTime()) / 86400000);
    upcomingReminders.push({
      id: `rental-${r.id}`,
      sortTime: endD.getTime(),
      vehicle: v ? `${v.make} ${v.model}` : (r.contract_no || `Contract #${r.id}`),
      category: 'Contract Expiry',
      categoryColor: 'warning',
      description: `Contract ${r.contract_no || `#${r.id}`} scheduled lease end`,
      date: formatShortDate(endD),
      urgency: daysLeft <= 7 ? 'high' : 'normal',
      targetTab: 'rentals'
    });
  }

  for (const m of scheduledMaintenance) {
    const vId = Number(m.vehicle_id);
    if (isFiltered && !filteredVehicleIds.has(vId)) continue;
    const v = vehicleById.get(vId);
    const dueD = new Date(m.next_service_date || m.service_date);
    if (isNaN(dueD.getTime()) || dueD > reminderCutoffMax) continue;
    const daysLeft = Math.ceil((dueD.getTime() - now.getTime()) / 86400000);
    upcomingReminders.push({
      id: `maint-${m.id}`,
      sortTime: dueD.getTime(),
      vehicle: v ? `${v.make} ${v.model} (${v.plate})` : `Vehicle #${vId}`,
      category: m.service_type?.toLowerCase().includes('oil') ? 'Oil Change' : 'Maintenance',
      categoryColor: 'warning',
      description: `${m.service_type || 'Scheduled Service'} (${m.status})`,
      date: formatShortDate(dueD),
      urgency: daysLeft <= 7 ? 'high' : 'normal',
      targetTab: 'maintenance'
    });
  }

  for (const p of activePolicies) {
    if (isFiltered && p.vehicle_id && !filteredVehicleIds.has(Number(p.vehicle_id))) continue;
    const expD = new Date(p.expiry_date);
    if (isNaN(expD.getTime()) || expD > reminderCutoffMax) continue;
    const daysLeft = Math.ceil((expD.getTime() - now.getTime()) / 86400000);
    upcomingReminders.push({
      id: `policy-${p.id}`,
      sortTime: expD.getTime(),
      vehicle: p.insurer_name || 'Insurance Policy',
      category: 'Insurance Renewal',
      categoryColor: 'info',
      description: `Policy #${p.policy_number} expires ${formatShortDate(expD)}`,
      date: formatShortDate(expD),
      urgency: daysLeft <= 14 ? 'high' : 'normal',
      targetTab: 'insurance'
    });
  }

  for (const c of upcomingCompliance) {
    if (!c.expiry_date) continue;
    const expD = new Date(c.expiry_date);
    if (isNaN(expD.getTime()) || expD > reminderCutoffMax) continue;
    if (isFiltered && c.entity_name) {
      const entityLower = c.entity_name.toLowerCase();
      const matched =
        filteredVehicles.some((v) => entityLower.includes(`${v.make} ${v.model}`.toLowerCase()) || (v.plate && entityLower.includes(v.plate.toLowerCase()))) ||
        filteredDrivers.some((d) => entityLower.includes(`${d.first_name} ${d.last_name}`.toLowerCase()));
      if (!matched) continue;
    }
    const daysLeft = Math.ceil((expD.getTime() - now.getTime()) / 86400000);
    upcomingReminders.push({
      id: `comp-${c.id}`,
      sortTime: expD.getTime(),
      vehicle: c.entity_name || c.category || 'Compliance Item',
      category: c.category || 'Compliance',
      categoryColor: 'info',
      description: c.title,
      date: formatShortDate(expD),
      urgency: daysLeft <= 7 ? 'high' : 'normal',
      targetTab: 'insurance'
    });
  }

  for (const doc of expiringDocuments) {
    if (!doc.expiry_date) continue;
    if (isFiltered && doc.vehicle_id && !filteredVehicleIds.has(Number(doc.vehicle_id))) continue;
    const expD = new Date(doc.expiry_date);
    if (isNaN(expD.getTime()) || expD > reminderCutoffMax) continue;
    const daysLeft = Math.ceil((expD.getTime() - now.getTime()) / 86400000);
    const v = doc.vehicle_id ? vehicleById.get(Number(doc.vehicle_id)) : null;
    upcomingReminders.push({
      id: `doc-${doc.id}`,
      sortTime: expD.getTime(),
      vehicle: v ? `${v.make} ${v.model}` : (doc.title || 'Compliance Document'),
      category: 'Document Expiry',
      categoryColor: 'info',
      description: `${doc.document_type || 'Document'} expires ${formatShortDate(expD)}`,
      date: formatShortDate(expD),
      urgency: daysLeft <= 14 ? 'high' : 'normal',
      targetTab: 'documents'
    });
  }

  upcomingReminders.sort((a, b) => a.sortTime - b.sortTime);
  const finalReminders = upcomingReminders.slice(0, 6).map(({ sortTime, ...rest }) => rest);

  // 8. Top Performing Vehicles from real ledger revenue & real vehicle expenses in active period
  const vehicleRevMap = {};
  scopedCharges
    .filter((c) => inDateRange(c.entry_date, bounds.currentStart, bounds.currentEnd))
    .forEach((c) => {
      const vId = c.rental_id ? rentalToVehicleMap.get(Number(c.rental_id)) : null;
      if (vId) {
        vehicleRevMap[vId] = (vehicleRevMap[vId] || 0) + Number(c.amount || 0);
      }
    });

  const vehicleExpMap = {};
  scopedExpenses
    .filter((e) => inDateRange(e.expense_date, bounds.currentStart, bounds.currentEnd))
    .forEach((e) => {
      const vId = e.vehicle_id
        ? Number(e.vehicle_id)
        : (e.rental_id ? rentalToVehicleMap.get(Number(e.rental_id)) : null);
      if (vId) {
        vehicleExpMap[vId] = (vehicleExpMap[vId] || 0) + Number(e.amount || 0);
      }
    });

  const vehiclesWithMetrics = filteredVehicles.map((v) => {
    const vId = Number(v.id);
    const vRev = Math.round(vehicleRevMap[vId] || 0);
    const vExp = Math.round(vehicleExpMap[vId] || 0);
    return {
      id: vId,
      name: `${v.make} ${v.model}`,
      plate: v.plate,
      make: v.make,
      model: v.model,
      revenue: vRev,
      expenses: vExp,
      profit: vRev - vExp
    };
  });

  vehiclesWithMetrics.sort((a, b) => b.revenue - a.revenue || b.profit - a.profit || a.id - b.id);

  const topVehicles = vehiclesWithMetrics.slice(0, 5).map((v, idx) => ({
    ...v,
    rank: idx + 1
  }));

  // 9. Real Jan-Dec SQL Monthly Ledger Chart (GROUP BY month from MySQL rows)
  const monthlyRevenueBuckets = Array(12).fill(0);
  const monthlyExpenseBuckets = Array(12).fill(0);

  scopedCharges.forEach((c) => {
    if (!c.entry_date) return;
    const dt = new Date(c.entry_date);
    if (!isNaN(dt.getTime()) && dt.getUTCFullYear() === activeYear) {
      monthlyRevenueBuckets[dt.getUTCMonth()] += Number(c.amount || 0);
    }
  });

  scopedExpenses.forEach((e) => {
    if (!e.expense_date) return;
    const dt = new Date(e.expense_date);
    if (!isNaN(dt.getTime()) && dt.getUTCFullYear() === activeYear) {
      monthlyExpenseBuckets[dt.getUTCMonth()] += Number(e.amount || 0);
    }
  });

  const fullYearTrend = MONTH_NAMES.map((m, idx) => ({
    month: m,
    revenue: Math.round(monthlyRevenueBuckets[idx]),
    expenses: Math.round(monthlyExpenseBuckets[idx])
  }));

  // Rolling last 6 calendar months ending at current month
  const last6MonthsTrend = [];
  for (let offset = 5; offset >= 0; offset--) {
    const dt = new Date(Date.UTC(activeYear, currentMonthIdx - offset, 1));
    const yr = dt.getUTCFullYear();
    const mo = dt.getUTCMonth();
    const mStart = new Date(Date.UTC(yr, mo, 1, 0, 0, 0, 0));
    const mEnd = new Date(Date.UTC(yr, mo + 1, 0, 23, 59, 59, 999));
    last6MonthsTrend.push({
      month: MONTH_NAMES[mo],
      revenue: sumChargesInRange(mStart, mEnd),
      expenses: sumExpensesInRange(mStart, mEnd)
    });
  }

  // Real current-month weekly breakdown (Week 1..4/5)
  const daysInCurMonth = new Date(Date.UTC(activeYear, currentMonthIdx + 1, 0)).getUTCDate();
  const weekRanges = [
    { label: 'Wk 1 (1-7)', startDay: 1, endDay: 7 },
    { label: 'Wk 2 (8-14)', startDay: 8, endDay: 14 },
    { label: 'Wk 3 (15-21)', startDay: 15, endDay: 21 },
    { label: `Wk 4 (22-${daysInCurMonth})`, startDay: 22, endDay: daysInCurMonth }
  ];
  const thisMonthWeeks = weekRanges.map((w) => {
    const wStart = new Date(Date.UTC(activeYear, currentMonthIdx, w.startDay, 0, 0, 0, 0));
    const wEnd = new Date(Date.UTC(activeYear, currentMonthIdx, w.endDay, 23, 59, 59, 999));
    return {
      month: w.label,
      revenue: sumChargesInRange(wStart, wEnd),
      expenses: sumExpensesInRange(wStart, wEnd)
    };
  });

  const revenueOverview = {
    'This Month': thisMonthWeeks,
    'Last 6 Months': last6MonthsTrend,
    'This Year': fullYearTrend
  };

  // 10. Financial Summary Bar Chart (Real SQL monthlyBars Jan-Dec + period totals)
  const financialSummary = {
    monthlyBars: fullYearTrend,
    totalRevenue: monthlyRevenue,
    totalExpenses: monthlyExpenses,
    netProfit,
    profitMarginChange: calcPercentChange(netProfit, prevNetProfit, bounds.periodSuffix)
  };

  return {
    kpis,
    fleetStatus: fleetStatusData,
    alerts: formattedAlerts,
    reminders: finalReminders,
    topVehicles,
    revenueOverview,
    financialSummary
  };
}

module.exports = {
  getDashboardData
};
