const prisma = require('../../config/prisma');
const db = require('../../config/db');

const DEFAULT_VEHICLE_PLACEHOLDER = '/placeholders/vehicle-default.svg';

const DEFAULT_STATUS_BY_ENUM = {
  available: 'Available',
  reserved: 'Reserved',
  rented: 'Rented',
  maintenance: 'Maintenance',
  unavailable: 'Unavailable',
  sold_retired: 'Sold / Retired'
};

const CORE_ID_TO_ENUM = {
  'VS-1': 'available',
  'VS-2': 'reserved',
  'VS-3': 'rented',
  'VS-4': 'maintenance',
  'VS-5': 'unavailable',
  'VS-6': 'sold_retired'
};

async function getConfiguredVehicleStatuses() {
  try {
    const row = await prisma.settings.findFirst({
      where: { setting_key: 'vehicle_statuses' }
    });
    if (row?.setting_value) {
      const parsed = JSON.parse(row.setting_value);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch (e) {}
  return [];
}

function resolveDbVehicleStatus(inputStatus, configuredStatuses = []) {
  const raw = String(inputStatus || 'Available').trim();
  const norm = raw.toLowerCase();

  const matchedCfg = (configuredStatuses || []).find(
    (s) => String(s?.name || '').trim().toLowerCase() === norm || s?.id === raw
  );

  if (matchedCfg) {
    const enumVal = CORE_ID_TO_ENUM[matchedCfg.id]
      || (norm === 'available' ? 'available'
        : norm === 'reserved' ? 'reserved'
        : norm === 'rented' ? 'rented'
        : norm === 'maintenance' ? 'maintenance'
        : norm === 'unavailable' ? 'unavailable'
        : (norm === 'sold/retired' || norm === 'sold / retired' || norm === 'sold_retired') ? 'sold_retired'
        : (matchedCfg.canRent ? 'available' : 'unavailable'));
    return { dbStatus: enumVal, displayStatus: matchedCfg.name };
  }

  const directMap = {
    available: 'available',
    reserved: 'reserved',
    rented: 'rented',
    maintenance: 'maintenance',
    unavailable: 'unavailable',
    'sold/retired': 'sold_retired',
    'sold / retired': 'sold_retired',
    sold_retired: 'sold_retired'
  };

  if (directMap[norm]) {
    return {
      dbStatus: directMap[norm],
      displayStatus: DEFAULT_STATUS_BY_ENUM[directMap[norm]] || raw
    };
  }

  return { dbStatus: 'unavailable', displayStatus: raw || 'Available' };
}

function parseFinancingMeta(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith('{')) {
      try {
        return JSON.parse(trimmed);
      } catch (e) {
        return { financingType: trimmed };
      }
    }
    return { financingType: trimmed };
  }
  return {};
}

function buildFinancingDetails(data = {}, existingMeta = {}) {
  const meta = { ...existingMeta };

  if (data.financingDetails !== undefined && typeof data.financingDetails === 'string' && !data.financingDetails.trim().startsWith('{')) {
    meta.financingType = data.financingDetails.trim() || meta.financingType;
  }
  if (data.financingType !== undefined) meta.financingType = data.financingType;
  if (data.lenderName !== undefined) meta.lenderName = data.lenderName;
  if (data.loanAmount !== undefined) meta.loanAmount = data.loanAmount === '' ? '' : Number(data.loanAmount) || 0;
  if (data.monthlyPayment !== undefined) meta.monthlyPayment = data.monthlyPayment === '' ? '' : Number(data.monthlyPayment) || 0;
  if (data.loanTermMonths !== undefined) meta.loanTermMonths = data.loanTermMonths === '' ? '' : Number(data.loanTermMonths) || 0;
  if (data.type !== undefined) meta.type = data.type;
  if (data.fuel !== undefined) meta.fuel = data.fuel;
  if (data.transmission !== undefined) meta.transmission = data.transmission;
  if (data.dailyRate !== undefined && data.dailyRate !== '') meta.dailyRate = Number(data.dailyRate) || 0;
  if (data.insuranceExpiry !== undefined) meta.insuranceExpiry = data.insuranceExpiry;
  if (data.registrationExpiry !== undefined) meta.registrationExpiry = data.registrationExpiry;
  if (data.notes !== undefined) meta.notes = data.notes;
  if (data.driver !== undefined) meta.assignedDriver = data.driver;
  if (data.displayStatus !== undefined) meta.displayStatus = data.displayStatus;
  if (data.mappedDbStatus !== undefined) meta.mappedDbStatus = data.mappedDbStatus;
  if (data.image !== undefined) meta.imageUrl = data.image;
  if (data.imageUrl !== undefined) meta.imageUrl = data.imageUrl;

  return JSON.stringify(meta);
}

function formatVehicle(v, configuredStatuses = []) {
  const activeRental = v.rentals && v.rentals[0];
  const meta = parseFinancingMeta(v.financing_details);
  const driverName = activeRental?.drivers
    ? ([activeRental.drivers.first_name, activeRental.drivers.last_name].filter(Boolean).join(' ').trim() || 'Unassigned')
    : ((meta.assignedDriver || '').trim() || 'Unassigned');

  const enumIdMatch = Object.entries(CORE_ID_TO_ENUM).find(([, eVal]) => eVal === v.status)?.[0];
  const cfgByEnumId = enumIdMatch ? configuredStatuses.find((s) => s.id === enumIdMatch) : null;

  const hasValidCustomDisplay =
    meta.displayStatus && (!meta.mappedDbStatus || meta.mappedDbStatus === v.status);

  const displayStatus = hasValidCustomDisplay
    ? meta.displayStatus
    : (cfgByEnumId?.name || DEFAULT_STATUS_BY_ENUM[v.status] || 'Available');

  const matchedCfg =
    configuredStatuses.find((s) => String(s?.name || '').trim().toLowerCase() === String(displayStatus).trim().toLowerCase()) ||
    cfgByEnumId ||
    null;

  const idNum = Number(v.id);
  const formattedId = `VEH-${String(idNum).padStart(3, '0')}`;

  let vehicleType = 'Sedan';
  const modelLower = (v.model || '').toLowerCase();
  const makeLower = (v.make || '').toLowerCase();

  if (modelLower.includes('suburban') || modelLower.includes('tahoe') || modelLower.includes('explorer') || modelLower.includes('suv')) {
    vehicleType = 'SUV';
  } else if (modelLower.includes('transit') || modelLower.includes('f-150') || modelLower.includes('truck') || modelLower.includes('cargo')) {
    vehicleType = 'Truck';
  } else if (makeLower.includes('tesla') || modelLower.includes('model 3') || modelLower.includes('ev') || modelLower.includes('electric')) {
    vehicleType = 'Electric';
  } else if (modelLower.includes('5 series') || modelLower.includes('s-class') || makeLower.includes('bmw') || makeLower.includes('mercedes')) {
    vehicleType = 'Luxury';
  } else if (modelLower.includes('camry') || modelLower.includes('accord') || modelLower.includes('sonata') || modelLower.includes('sedan')) {
    vehicleType = 'Sedan';
  }

  const isEv = makeLower.includes('tesla') || modelLower.includes('ev') || modelLower.includes('electric');
  const purchaseDateStr = v.purchase_date
    ? new Date(v.purchase_date).toISOString().split('T')[0]
    : '';

  return {
    id: formattedId,
    dbId: idNum,
    name: `${v.make} ${v.model}`.trim(),
    plate: v.plate,
    make: v.make,
    model: v.model,
    year: v.year,
    type: meta.type || vehicleType,
    fuel: meta.fuel || (isEv ? 'Electric' : 'Gasoline'),
    transmission: meta.transmission || 'Automatic',
    status: displayStatus,
    coreStatus: v.status,
    statusColor: matchedCfg?.color || null,
    canRent: matchedCfg ? Boolean(matchedCfg.canRent) : (v.status === 'available'),
    driver: driverName,
    color: v.color || '',
    mileage: `${(v.mileage || 0).toLocaleString()} mi`,
    rawMileage: v.mileage || 0,
    vin: v.vin || '',
    purchaseDate: purchaseDateStr,
    purchasePrice: v.purchase_price !== null && v.purchase_price !== undefined ? Number(v.purchase_price) : 0,
    location: v.location || '',
    depotLocation: v.location || '',
    financingType: meta.financingType || '',
    lenderName: meta.lenderName ?? '',
    loanAmount: meta.loanAmount ?? '',
    monthlyPayment: meta.monthlyPayment ?? '',
    loanTermMonths: meta.loanTermMonths ?? '',
    insuranceExpiry: meta.insuranceExpiry || '',
    registrationExpiry: meta.registrationExpiry || '',
    notes: meta.notes ?? '',
    image: meta.imageUrl || meta.image || DEFAULT_VEHICLE_PLACEHOLDER,
    dailyRate: activeRental ? Math.round(Number(activeRental.weekly_rate) / 7) : (Number(meta.dailyRate) || 0),
    revenueMtd: Number(v.revenueMtd || 0)
  };
}

/**
 * Compute real current-month (MTD) revenue per vehicle from active MySQL ledger charges.
 */
async function getVehicleMtdRevenueMap(vehicleIds = []) {
  const ids = vehicleIds.map((id) => Number(id)).filter((n) => !Number.isNaN(n) && n > 0);
  const revenueMap = new Map();
  if (ids.length === 0) return revenueMap;

  const vehicleRentals = await db('rentals')
    .whereIn('vehicle_id', ids)
    .select('id', 'vehicle_id')
    .catch(() => []);

  if (vehicleRentals.length === 0) return revenueMap;

  const rentalToVehicle = new Map(vehicleRentals.map((r) => [Number(r.id), Number(r.vehicle_id)]));
  const rentalIds = Array.from(rentalToVehicle.keys());

  const now = new Date();
  const curStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0));
  const curEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59, 999));

  const charges = await db('ledger_entries')
    .whereIn('rental_id', rentalIds)
    .where('entry_type', 'charge')
    .where(function () {
      this.whereNull('status').orWhereNotIn('status', ['Reversed', 'Reversed & Offset']);
    })
    .select('rental_id', 'amount', 'entry_date', 'created_at')
    .catch(() => []);

  for (const ch of charges) {
    const dt = ch.entry_date ? new Date(ch.entry_date) : (ch.created_at ? new Date(ch.created_at) : null);
    if (!dt || Number.isNaN(dt.getTime()) || dt < curStart || dt > curEnd) continue;
    const vId = rentalToVehicle.get(Number(ch.rental_id));
    if (!vId) continue;
    revenueMap.set(vId, Math.round(((revenueMap.get(vId) || 0) + Number(ch.amount || 0)) * 100) / 100);
  }

  return revenueMap;
}

async function getAllVehicles() {
  const [list, configuredStatuses, activeRentals, drivers] = await Promise.all([
    prisma.vehicles.findMany({
      where: { archived_at: null },
      orderBy: { id: 'desc' }
    }),
    getConfiguredVehicleStatuses(),
    prisma.rentals.findMany({ where: { status: 'active' } }).catch(() => []),
    prisma.drivers.findMany().catch(() => [])
  ]);

  const revenueMap = await getVehicleMtdRevenueMap(list.map((v) => v.id));
  const driverMap = new Map(drivers.map((d) => [String(d.id), d]));

  const rentalsByVehicle = new Map();
  for (const r of activeRentals) {
    const d = r.driver_id ? driverMap.get(String(r.driver_id)) || null : null;
    rentalsByVehicle.set(String(r.vehicle_id), [{ ...r, drivers: d }]);
  }

  return list.map((v) => {
    const vRentals = rentalsByVehicle.get(String(v.id)) || [];
    const revenueMtd = revenueMap.get(Number(v.id)) || 0;
    return formatVehicle({ ...v, rentals: vRentals, revenueMtd }, configuredStatuses);
  });
}

async function getVehicleById(id) {
  let searchCondition = {};
  if (String(id).startsWith('VEH-')) {
    const rawId = parseInt(String(id).replace('VEH-', ''), 10);
    searchCondition = { id: BigInt(rawId) };
  } else if (!isNaN(Number(id))) {
    searchCondition = { id: BigInt(id) };
  } else {
    searchCondition = { plate: String(id) };
  }

  const [v, configuredStatuses] = await Promise.all([
    prisma.vehicles.findFirst({ where: searchCondition }),
    getConfiguredVehicleStatuses()
  ]);

  if (!v) {
    const err = new Error(`Vehicle "${id}" not found`);
    err.status = 404;
    throw err;
  }

  // Safely resolve active rental, driver, and MTD DB revenue without relational join crashes
  const [activeRental, revenueMap] = await Promise.all([
    prisma.rentals.findFirst({
      where: { vehicle_id: v.id, status: 'active' }
    }).catch(() => null),
    getVehicleMtdRevenueMap([v.id])
  ]);

  let driver = null;
  if (activeRental && activeRental.driver_id) {
    driver = await prisma.drivers.findFirst({
      where: { id: activeRental.driver_id }
    }).catch(() => null);
  }

  return formatVehicle(
    {
      ...v,
      rentals: activeRental ? [{ ...activeRental, drivers: driver }] : [],
      revenueMtd: revenueMap.get(Number(v.id)) || 0
    },
    configuredStatuses
  );
}

async function clearPreviousDriverAssignments(driverName, excludeVehicleId) {
  const trimmed = (driverName || '').trim();
  if (!trimmed || trimmed.toLowerCase() === 'unassigned') return;

  const activeVehicles = await prisma.vehicles.findMany({
    where: {
      archived_at: null,
      id: { not: excludeVehicleId }
    }
  }).catch(() => []);

  const activeRentals = await prisma.rentals.findMany({
    where: { status: 'active' },
    select: { vehicle_id: true }
  }).catch(() => []);
  const rentedVehicleIds = new Set(activeRentals.map((r) => String(r.vehicle_id)));

  for (const v of activeVehicles) {
    if (rentedVehicleIds.has(String(v.id))) continue;
    const meta = parseFinancingMeta(v.financing_details);
    if ((meta.assignedDriver || '').trim().toLowerCase() === trimmed.toLowerCase()) {
      meta.assignedDriver = 'Unassigned';
      await prisma.vehicles.update({
        where: { id: v.id },
        data: { financing_details: JSON.stringify(meta), updated_at: new Date() }
      });
    }
  }
}

async function createVehicle(data) {
  const configuredStatuses = await getConfiguredVehicleStatuses();
  const { dbStatus, displayStatus } = resolveDbVehicleStatus(data.status || 'Available', configuredStatuses);
  const createPayload = { ...data, displayStatus, mappedDbStatus: dbStatus };

  const mileageNum = data.mileage ? parseInt(String(data.mileage).replace(/[^0-9]/g, ''), 10) || 0 : 0;
  const cleanVin = (data.vin || '').toUpperCase().trim();
  const cleanPlate = (data.plate || '').toUpperCase().trim();
  const parsedYear = parseInt(data.year, 10);
  const parsedPrice = parseFloat(data.purchasePrice);
  const parsedDate = data.purchaseDate ? new Date(data.purchaseDate) : null;

  // Reject duplicate VIN or Plate on active vehicles
  const activeDuplicate = await prisma.vehicles.findFirst({
    where: {
      archived_at: null,
      OR: [
        ...(cleanVin ? [{ vin: cleanVin }] : []),
        ...(cleanPlate ? [{ plate: cleanPlate }] : [])
      ]
    }
  });

  if (activeDuplicate) {
    const field = activeDuplicate.vin === cleanVin ? `VIN "${cleanVin}"` : `License Plate "${cleanPlate}"`;
    const err = new Error(`A vehicle with ${field} already exists in the active fleet.`);
    err.status = 409;
    throw err;
  }

  // If a vehicle with the exact VIN or Plate was previously archived, restore/update it
  const existingArchived = await prisma.vehicles.findFirst({
    where: {
      archived_at: { not: null },
      OR: [
        ...(cleanVin ? [{ vin: cleanVin }] : []),
        ...(cleanPlate ? [{ plate: cleanPlate }] : [])
      ]
    }
  });

  if (existingArchived) {
    const existingMeta = parseFinancingMeta(existingArchived.financing_details);
    const updated = await prisma.vehicles.update({
      where: { id: existingArchived.id },
      data: {
        vin: cleanVin,
        plate: cleanPlate,
        make: (data.make || existingArchived.make).trim(),
        model: (data.model || existingArchived.model).trim(),
        year: !isNaN(parsedYear) ? parsedYear : existingArchived.year,
        color: data.color !== undefined ? String(data.color).trim() : (existingArchived.color || 'White'),
        mileage: mileageNum || existingArchived.mileage,
        status: dbStatus,
        purchase_date: parsedDate && !isNaN(parsedDate.getTime()) ? parsedDate : (existingArchived.purchase_date || new Date()),
        purchase_price: !isNaN(parsedPrice) ? parsedPrice : (existingArchived.purchase_price || 28000.00),
        location: data.location || data.depotLocation || existingArchived.location || 'Main Yard Hub',
        financing_details: buildFinancingDetails(createPayload, existingMeta),
        archived_at: null
      }
    });
    return getVehicleById(Number(updated.id));
  }

  const created = await prisma.vehicles.create({
    data: {
      vin: cleanVin,
      plate: cleanPlate,
      make: (data.make || 'Toyota').trim(),
      model: (data.model || 'Camry').trim(),
      year: !isNaN(parsedYear) ? parsedYear : 2024,
      color: (data.color || 'White').trim(),
      mileage: mileageNum,
      status: dbStatus,
      purchase_date: parsedDate && !isNaN(parsedDate.getTime()) ? parsedDate : new Date(),
      purchase_price: !isNaN(parsedPrice) ? parsedPrice : 28000.00,
      location: data.location || data.depotLocation || 'Main Yard Hub',
      financing_details: buildFinancingDetails(createPayload)
    }
  });

  if (data.driver) {
    await clearPreviousDriverAssignments(data.driver, created.id);
  }

  return getVehicleById(Number(created.id));
}

async function updateVehicle(id, updates) {
  let searchCondition = null;
  const rawStr = String(id).trim();
  if (rawStr.toUpperCase().startsWith('VEH-')) {
    const rawId = parseInt(rawStr.toUpperCase().replace('VEH-', ''), 10);
    if (!isNaN(rawId)) {
      searchCondition = { id: BigInt(rawId) };
    }
  } else if (!isNaN(Number(rawStr))) {
    searchCondition = { id: BigInt(rawStr) };
  } else {
    searchCondition = {
      OR: [
        { plate: rawStr },
        { vin: rawStr }
      ]
    };
  }

  let existing = searchCondition
    ? await prisma.vehicles.findFirst({ where: searchCondition })
    : null;

  if (!existing && (updates.plate || updates.vin)) {
    existing = await prisma.vehicles.findFirst({
      where: {
        archived_at: null,
        OR: [
          ...(updates.plate ? [{ plate: updates.plate.toUpperCase().trim() }] : []),
          ...(updates.vin ? [{ vin: updates.vin.toUpperCase().trim() }] : [])
        ]
      }
    });
  }

  if (!existing) {
    const err = new Error(`Vehicle "${id}" not found`);
    err.status = 404;
    throw err;
  }

  const cleanVin = updates.vin !== undefined ? String(updates.vin).toUpperCase().trim() : undefined;
  const cleanPlate = updates.plate !== undefined ? String(updates.plate).toUpperCase().trim() : undefined;

  if (cleanVin) {
    const dupVin = await prisma.vehicles.findFirst({
      where: {
        vin: cleanVin,
        id: { not: existing.id }
      }
    });
    if (dupVin) {
      const err = new Error(`VIN "${cleanVin}" is already assigned to another vehicle${dupVin.archived_at ? ' (archived)' : ''}.`);
      err.status = 409;
      throw err;
    }
  }

  if (cleanPlate) {
    const dupPlate = await prisma.vehicles.findFirst({
      where: {
        plate: cleanPlate,
        id: { not: existing.id }
      }
    });
    if (dupPlate) {
      const err = new Error(`License Plate "${cleanPlate}" is already assigned to another vehicle${dupPlate.archived_at ? ' (archived)' : ''}.`);
      err.status = 409;
      throw err;
    }
  }

  const dataToUpdate = {};
  const statusUpdates = { ...updates };
  if (updates.status) {
    const configuredStatuses = await getConfiguredVehicleStatuses();
    const { dbStatus, displayStatus } = resolveDbVehicleStatus(updates.status, configuredStatuses);
    dataToUpdate.status = dbStatus;
    statusUpdates.displayStatus = displayStatus;
    statusUpdates.mappedDbStatus = dbStatus;
  }
  if (updates.mileage !== undefined) {
    const digits = String(updates.mileage).replace(/[^0-9]/g, '');
    if (digits !== '') {
      const parsedMileage = parseInt(digits, 10);
      if (!isNaN(parsedMileage)) dataToUpdate.mileage = parsedMileage;
    }
  }
  if (cleanPlate) dataToUpdate.plate = cleanPlate;
  if (updates.make !== undefined && String(updates.make).trim()) dataToUpdate.make = String(updates.make).trim();
  if (updates.model !== undefined && String(updates.model).trim()) dataToUpdate.model = String(updates.model).trim();
  if (updates.year !== undefined) {
    const parsedYear = parseInt(updates.year, 10);
    if (!isNaN(parsedYear)) dataToUpdate.year = parsedYear;
  }
  if (updates.color !== undefined) dataToUpdate.color = String(updates.color).trim();
  if (cleanVin) dataToUpdate.vin = cleanVin;

  if (updates.purchaseDate !== undefined || updates.purchase_date !== undefined) {
    const dateVal = updates.purchaseDate || updates.purchase_date;
    if (dateVal) {
      const parsedDate = new Date(dateVal);
      if (!isNaN(parsedDate.getTime())) dataToUpdate.purchase_date = parsedDate;
    }
  }
  if (updates.purchasePrice !== undefined || updates.purchase_price !== undefined) {
    const rawPrice = updates.purchasePrice !== undefined ? updates.purchasePrice : updates.purchase_price;
    const parsedPrice = parseFloat(rawPrice);
    if (!isNaN(parsedPrice)) dataToUpdate.purchase_price = parsedPrice;
  }
  if (updates.location !== undefined || updates.depotLocation !== undefined) {
    dataToUpdate.location = updates.location || updates.depotLocation;
  }

  const existingMeta = parseFinancingMeta(existing.financing_details);
  dataToUpdate.financing_details = buildFinancingDetails(statusUpdates, existingMeta);
  dataToUpdate.updated_at = new Date();

  await prisma.vehicles.update({
    where: { id: existing.id },
    data: dataToUpdate
  });

  if (updates.driver !== undefined) {
    await clearPreviousDriverAssignments(updates.driver, existing.id);
  }

  return getVehicleById(Number(existing.id));
}

async function deleteVehicle(id) {
  let searchCondition = null;
  if (String(id).startsWith('VEH-')) {
    const rawId = parseInt(String(id).replace('VEH-', ''), 10);
    searchCondition = { id: BigInt(rawId) };
  } else if (!isNaN(Number(id))) {
    searchCondition = { id: BigInt(id) };
  } else {
    searchCondition = {
      OR: [
        { plate: String(id) },
        { vin: String(id) }
      ]
    };
  }

  let existing = await prisma.vehicles.findFirst({
    where: searchCondition
  });

  if (!existing) {
    existing = await prisma.vehicles.findFirst({
      where: {
        OR: [
          { plate: String(id).toUpperCase().trim() },
          { vin: String(id).toUpperCase().trim() }
        ]
      }
    });
  }

  if (existing) {
    const vId = existing.id;
    try {
      // 1. Clean up or unlink child relations so foreign keys don't block deletion
      await prisma.rentals.deleteMany({ where: { vehicle_id: vId } }).catch(() => { });
      await prisma.documents.deleteMany({ where: { vehicle_id: vId } }).catch(() => { });
      await prisma.maintenance_records.deleteMany({ where: { vehicle_id: vId } }).catch(() => { });
      await prisma.tolls_tickets.deleteMany({ where: { vehicle_id: vId } }).catch(() => { });
      await prisma.insurance_claims.deleteMany({ where: { vehicle_id: vId } }).catch(() => { });
      await prisma.insurance_policies.deleteMany({ where: { vehicle_id: vId } }).catch(() => { });
      await prisma.inspections.deleteMany({ where: { vehicle_id: vId } }).catch(() => { });
      await prisma.expenses.deleteMany({ where: { vehicle_id: vId } }).catch(() => { });
      await prisma.accidents.deleteMany({ where: { vehicle_id: vId } }).catch(() => { });

      // 2. Delete row from vehicles table
      await prisma.vehicles.delete({
        where: { id: vId }
      });
      return { success: true, message: `Vehicle ${id} permanently removed from database` };
    } catch (delErr) {
      console.warn('Direct delete fallback to archive:', delErr?.message);
      await prisma.vehicles.update({
        where: { id: vId },
        data: {
          status: 'sold_retired',
          archived_at: new Date()
        }
      });
      return { success: true, message: `Vehicle ${id} successfully archived.` };
    }
  }

  return { success: true, message: 'Vehicle already removed or not found' };
}

function toIsoDate(val) {
  if (!val) return '';
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().split('T')[0];
}

function diffDaysInclusive(startVal, endVal, capDate = new Date()) {
  if (!startVal) return 0;
  const start = new Date(startVal);
  if (Number.isNaN(start.getTime())) return 0;
  const rawEnd = endVal ? new Date(endVal) : capDate;
  const end = rawEnd > capDate ? capDate : rawEnd;
  if (end < start) return 0;
  return Math.max(1, Math.round((end - start) / 86400000));
}

function overlapDaysWithRange(startVal, endVal, rangeStart, rangeEnd) {
  if (!startVal) return 0;
  const s = new Date(startVal);
  const e = endVal ? new Date(endVal) : rangeEnd;
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return 0;
  const start = s > rangeStart ? s : rangeStart;
  const end = e < rangeEnd ? e : rangeEnd;
  if (end < start) return 0;
  return Math.max(1, Math.round((end - start) / 86400000));
}

function isSameYearMonth(dateVal, now) {
  if (!dateVal) return false;
  const d = new Date(dateVal);
  return !Number.isNaN(d.getTime()) && d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
}

const DOC_BADGE_MAP = {
  title: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  registration: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  insurance: 'bg-blue-50 text-blue-700 border-blue-200',
  purchase: 'bg-amber-50 text-amber-700 border-amber-200',
  inspection: 'bg-purple-50 text-purple-700 border-purple-200',
  maintenance: 'bg-cyan-50 text-cyan-700 border-cyan-200',
  accident: 'bg-rose-50 text-rose-700 border-rose-200',
  warranty: 'bg-teal-50 text-teal-700 border-teal-200',
  sale: 'bg-slate-100 text-slate-700 border-slate-200'
};

/**
 * Retrieve 100% live MySQL-backed details for all 7 tabs of VehicleDetailsModal.
 */
async function getVehicleDetails(id) {
  const vehicle = await getVehicleById(id);
  const vId = Number(vehicle.dbId);
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

  const [
    rentalRows,
    assignmentRows,
    maintenanceRows,
    documentRows,
    expenseRows,
    policyRows,
    complianceRows
  ] = await Promise.all([
    db('rentals')
      .leftJoin('drivers', 'rentals.driver_id', 'drivers.id')
      .where('rentals.vehicle_id', vId)
      .select(
        'rentals.*',
        'drivers.first_name as driver_first_name',
        'drivers.last_name as driver_last_name',
        'drivers.phone as driver_phone'
      )
      .orderBy('rentals.start_date', 'desc')
      .catch(() => []),
    db('vehicle_assignments')
      .leftJoin('drivers', 'vehicle_assignments.driver_id', 'drivers.id')
      .where('vehicle_assignments.vehicle_id', vId)
      .select(
        'vehicle_assignments.*',
        'drivers.first_name as driver_first_name',
        'drivers.last_name as driver_last_name'
      )
      .orderBy('vehicle_assignments.start_date', 'desc')
      .catch(() => []),
    db('maintenance_records')
      .leftJoin('vendors', 'maintenance_records.vendor_id', 'vendors.id')
      .where('maintenance_records.vehicle_id', vId)
      .select('maintenance_records.*', 'vendors.name as vendor_name')
      .orderBy('maintenance_records.service_date', 'desc')
      .catch(() => []),
    db('documents')
      .where('vehicle_id', vId)
      .orderBy('created_at', 'desc')
      .catch(() => []),
    db('expenses')
      .leftJoin('vendors', 'expenses.vendor_id', 'vendors.id')
      .where('expenses.vehicle_id', vId)
      .select('expenses.*', 'vendors.name as vendor_name')
      .orderBy('expenses.expense_date', 'desc')
      .catch(() => []),
    db('insurance_policies')
      .where(function () {
        this.where('vehicle_id', vId);
        if (vehicle.plate) this.orWhere('vehicles_covered', 'like', `%${vehicle.plate}%`);
        if (vehicle.id) this.orWhere('vehicles_covered', 'like', `%${vehicle.id}%`);
      })
      .orderBy('expiry_date', 'desc')
      .catch(() => []),
    db('compliance_records')
      .where(function () {
        this.where({ entity_type: 'vehicle', entity_id: String(vId) });
        if (vehicle.plate) this.orWhere('entity_name', 'like', `%${vehicle.plate}%`);
        if (vehicle.id) this.orWhere('entity_name', 'like', `%${vehicle.id}%`);
      })
      .orderBy('expiry_date', 'desc')
      .catch(() => [])
  ]);

  const rentalIds = rentalRows.map((r) => Number(r.id)).filter(Boolean);
  const ledgerRows = rentalIds.length > 0
    ? await db('ledger_entries')
        .whereIn('rental_id', rentalIds)
        .orderBy('entry_date', 'desc')
        .catch(() => [])
    : [];

  // Aggregate ledger totals by rental_id
  const paidByRental = new Map();
  const chargedByRental = new Map();
  let revenueMtd = 0;
  let revenueLifetime = 0;

  for (const le of ledgerRows) {
    const rid = Number(le.rental_id);
    const amt = Number(le.amount || 0);
    if (le.entry_type === 'payment') {
      paidByRental.set(rid, (paidByRental.get(rid) || 0) + amt);
      revenueLifetime += amt;
      if (isSameYearMonth(le.entry_date || le.created_at, now)) {
        revenueMtd += amt;
      }
    } else if (le.entry_type === 'charge') {
      chargedByRental.set(rid, (chargedByRental.get(rid) || 0) + amt);
    } else if (le.entry_type === 'refund') {
      revenueLifetime -= amt;
      if (isSameYearMonth(le.entry_date || le.created_at, now)) {
        revenueMtd -= amt;
      }
    }
  }

  // Format Rental History (Tab 2)
  const rentals = rentalRows.map((r) => {
    const driverName = r.driver_first_name
      ? `${r.driver_first_name} ${r.driver_last_name || ''}`.trim()
      : 'Unassigned';
    const dailyRate = Math.round((Number(r.weekly_rate || 0) / 7) * 100) / 100;
    const paidTotal = paidByRental.get(Number(r.id)) || 0;
    const chargedTotal = chargedByRental.get(Number(r.id)) || 0;
    const rentalDays = diffDaysInclusive(r.start_date, r.end_date, now);
    const estimatedTotal = Math.round(dailyRate * rentalDays * 100) / 100;
    const totalAmount = paidTotal > 0 ? paidTotal : (chargedTotal > 0 ? chargedTotal : estimatedTotal);

    const statusCap = r.status
      ? r.status.charAt(0).toUpperCase() + r.status.slice(1).toLowerCase()
      : 'Active';

    let paymentStatus = 'Pending';
    if (paidTotal > 0 && (chargedTotal === 0 || paidTotal >= chargedTotal)) {
      paymentStatus = 'Paid';
    } else if (paidTotal > 0 && paidTotal < chargedTotal) {
      paymentStatus = 'Partial Payment';
    }

    return {
      id: r.contract_no || `RNT-${String(r.id).padStart(3, '0')}`,
      rawId: Number(r.id),
      customer: driverName,
      customerPhone: r.driver_phone || '—',
      startDate: toIsoDate(r.start_date) || '—',
      endDate: r.end_date ? toIsoDate(r.end_date) : 'Ongoing',
      rentalType: 'Commercial Lease',
      dailyRate,
      totalAmount,
      depositAmount: Number(r.deposit_amount || 0),
      paymentStatus,
      status: statusCap,
      notes: r.terms || ''
    };
  });

  // Format Driver Assignment History (Tab 3) combining vehicle_assignments + rental handovers
  const driverHistory = assignmentRows.map((a, idx) => {
    const driverName = a.driver_first_name
      ? `${a.driver_first_name} ${a.driver_last_name || ''}`.trim()
      : 'Unassigned';
    const isCurrent = !a.end_date;
    return {
      id: `DAH-${String(a.id || idx + 1).padStart(3, '0')}`,
      driver: driverName,
      period: `${toIsoDate(a.start_date) || '—'} – ${a.end_date ? toIsoDate(a.end_date) : 'Present'}`,
      handoverDate: toIsoDate(a.start_date),
      returnDate: a.end_date ? toIsoDate(a.end_date) : 'Active in Service',
      handoverOdometer: '—',
      returnOdometer: isCurrent ? 'Active in Service' : '—',
      status: isCurrent ? 'Active Assignment' : 'Completed Handover',
      condition: a.notes || 'Recorded assignment entry',
      isCurrent
    };
  });

  if (driverHistory.length === 0 && rentalRows.length > 0) {
    for (const r of rentalRows) {
      const driverName = r.driver_first_name
        ? `${r.driver_first_name} ${r.driver_last_name || ''}`.trim()
        : 'Unassigned';
      const isCurrent = String(r.status).toLowerCase() === 'active';
      driverHistory.push({
        id: `DAH-RNT-${r.id}`,
        driver: driverName,
        period: `${toIsoDate(r.start_date) || '—'} – ${r.end_date ? toIsoDate(r.end_date) : 'Present'}`,
        handoverDate: toIsoDate(r.start_date),
        returnDate: r.end_date ? toIsoDate(r.end_date) : 'Active in Service',
        handoverOdometer: r.mileage_at_pickup !== null && r.mileage_at_pickup !== undefined
          ? `${Number(r.mileage_at_pickup).toLocaleString()} mi`
          : '—',
        returnOdometer: isCurrent
          ? 'Active in Service'
          : (r.mileage_at_return !== null && r.mileage_at_return !== undefined
              ? `${Number(r.mileage_at_return).toLocaleString()} mi`
              : '—'),
        status: isCurrent ? 'Active Assignment' : 'Completed Handover',
        condition: r.terms || `Rental contract ${r.contract_no || `#${r.id}`}`,
        isCurrent
      });
    }
  }

  // Format Maintenance Records (Tab 4)
  const maintenanceRecords = maintenanceRows.map((m) => ({
    id: `MNT-${String(m.id).padStart(3, '0')}`,
    rawId: Number(m.id),
    category: m.service_type || 'General Maintenance',
    type: m.description || m.service_type || 'Workshop Service',
    provider: m.vendor_name || 'In-House / Unspecified',
    serviceDate: toIsoDate(m.service_date) || '—',
    nextServiceDate: toIsoDate(m.next_service_date) || '—',
    mileage: m.odometer !== null && m.odometer !== undefined ? `${Number(m.odometer).toLocaleString()} mi` : '—',
    cost: Number(m.cost || 0),
    status: m.status ? m.status.charAt(0).toUpperCase() + m.status.slice(1).toLowerCase() : 'Completed',
    notes: m.description || ''
  }));

  // Format Documents (Tab 5)
  const documents = documentRows.map((d) => {
    const docType = d.document_type || 'General';
    const typeLower = docType.toLowerCase();
    const matchedKey = Object.keys(DOC_BADGE_MAP).find((k) => typeLower.includes(k));
    const badgeColor = matchedKey ? DOC_BADGE_MAP[matchedKey] : 'bg-slate-100 text-slate-700 border-slate-200';
    let parsedMeta = {};
    try {
      parsedMeta = d.notes && d.notes.startsWith('{') ? JSON.parse(d.notes) : {};
    } catch {
      parsedMeta = {};
    }

    const expiryStr = toIsoDate(d.expiry_date);
    const isExpired = expiryStr && new Date(expiryStr) < now;

    return {
      id: `DOC-${String(d.id).padStart(3, '0')}`,
      rawId: Number(d.id),
      title: d.title || 'Vehicle Document',
      name: d.title || 'Vehicle Document',
      category: parsedMeta.category || docType,
      badgeColor,
      issueDate: toIsoDate(d.created_at) || '—',
      expiryDate: expiryStr || 'No Expiry',
      fileSize: d.file_size ? `${Math.max(1, Math.round(Number(d.file_size) / 1024))} KB` : (d.mime_type || 'File'),
      fileType: (d.mime_type || '').includes('pdf') ? 'pdf' : 'file',
      fileUrl: d.file_url || '',
      status: isExpired ? 'Expired' : 'Verified',
      description: parsedMeta.notes || (!d.notes?.startsWith('{') ? d.notes : '') || 'Stored in fleet document repository.'
    };
  });

  // Format Expenses (Tab 6)
  const expensesItems = expenseRows.map((e) => ({
    id: `EXP-${String(e.id).padStart(3, '0')}`,
    rawId: Number(e.id),
    date: toIsoDate(e.expense_date) || '—',
    category: e.category || 'Operating Expense',
    vendor: e.vendor_name || 'Unspecified Vendor',
    amount: Number(e.amount || 0),
    description: e.description || e.category || '',
    paymentMethod: e.payment_method ? e.payment_method.replace(/_/g, ' ') : '—',
    status: e.status ? e.status.charAt(0).toUpperCase() + e.status.slice(1).toLowerCase() : 'Recorded'
  }));
  const totalExpenses = Math.round(expensesItems.reduce((sum, item) => sum + item.amount, 0) * 100) / 100;

  // Compute Real Profitability (Tab 7)
  let operatingExpensesMtd = 0;
  let operatingExpensesLifetime = 0;
  let insuranceCostMtd = 0;
  let insuranceCostLifetime = 0;
  let repairsCostMtd = 0;
  let repairsCostLifetime = 0;
  let expenseMaintMtd = 0;
  let expenseMaintLifetime = 0;

  for (const e of expenseRows) {
    const amt = Number(e.amount || 0);
    const cat = String(e.category || '').toLowerCase();
    const inMonth = isSameYearMonth(e.expense_date || e.created_at, now);

    if (cat.includes('insurance')) {
      insuranceCostLifetime += amt;
      if (inMonth) insuranceCostMtd += amt;
    } else if (cat.includes('repair') || cat.includes('accident') || cat.includes('body')) {
      repairsCostLifetime += amt;
      if (inMonth) repairsCostMtd += amt;
    } else if (cat.includes('maint') || cat.includes('service') || cat.includes('oil') || cat.includes('tire') || cat.includes('brake')) {
      expenseMaintLifetime += amt;
      if (inMonth) expenseMaintMtd += amt;
    } else {
      operatingExpensesLifetime += amt;
      if (inMonth) operatingExpensesMtd += amt;
    }
  }

  let maintLogMtd = 0;
  let maintLogLifetime = 0;
  for (const m of maintenanceRows) {
    const amt = Number(m.cost || 0);
    maintLogLifetime += amt;
    if (isSameYearMonth(m.service_date || m.created_at, now)) {
      maintLogMtd += amt;
    }
  }

  const maintenanceCostMtd = Math.round((expenseMaintMtd + maintLogMtd) * 100) / 100;
  const maintenanceCostLifetime = Math.round((expenseMaintLifetime + maintLogLifetime) * 100) / 100;

  const rentalDaysMtd = rentalRows.reduce(
    (sum, r) => sum + overlapDaysWithRange(r.start_date, r.end_date, monthStart, now),
    0
  );
  const daysElapsedInMonth = Math.max(1, now.getDate());
  const downtimeDaysMtd = Math.max(0, daysElapsedInMonth - Math.min(daysElapsedInMonth, rentalDaysMtd));

  const rentalDaysLifetime = rentalRows.reduce(
    (sum, r) => sum + diffDaysInclusive(r.start_date, r.end_date, now),
    0
  );
  const fleetAnchorDate = vehicle.purchaseDate || null;
  const rawDbCreated = await db('vehicles').where({ id: vId }).select('created_at').first().catch(() => null);
  const totalAgeDays = Math.max(rentalDaysLifetime, diffDaysInclusive(fleetAnchorDate || rawDbCreated?.created_at, null, now));
  const downtimeDaysLifetime = Math.max(0, totalAgeDays - rentalDaysLifetime);

  const purchasePrice = Number(vehicle.purchasePrice || 0);
  const monthlyLoanPayment = Number(vehicle.monthlyPayment || 0);
  const financingCostMtd = 0;
  const financingCostLifetime = 0;

  const monthsOwned = fleetAnchorDate
    ? Math.max(1, Math.round(diffDaysInclusive(fleetAnchorDate, null, now) / 30))
    : 1;
  const monthlyDepreciation = purchasePrice > 0 ? Math.round((purchasePrice * 0.8) / 60) : 0;
  const depreciationCostMtd = monthlyDepreciation;
  const depreciationCostLifetime = monthlyDepreciation * monthsOwned;

  const totalDirectCostsMtd = operatingExpensesMtd + insuranceCostMtd + maintenanceCostMtd + repairsCostMtd;
  const totalDirectCostsLifetime = operatingExpensesLifetime + insuranceCostLifetime + maintenanceCostLifetime + repairsCostLifetime;
  const totalAccountingCostsMtd = totalDirectCostsMtd + financingCostMtd + depreciationCostMtd;
  const totalAccountingCostsLifetime = totalDirectCostsLifetime + financingCostLifetime + depreciationCostLifetime;

  const cashOutMtd = totalDirectCostsMtd + monthlyLoanPayment;
  const cashFlowMtd = Math.round((revenueMtd - cashOutMtd) * 100) / 100;
  const cashFlowLifetime = Math.round((revenueLifetime - (totalDirectCostsLifetime + (monthlyLoanPayment * monthsOwned))) * 100) / 100;

  const operatingProfitMtd = Math.round((revenueMtd - totalDirectCostsMtd) * 100) / 100;
  const operatingProfitLifetime = Math.round((revenueLifetime - totalDirectCostsLifetime) * 100) / 100;
  const accountingProfitMtd = Math.round((revenueMtd - totalAccountingCostsMtd) * 100) / 100;
  const accountingProfitLifetime = Math.round((revenueLifetime - totalAccountingCostsLifetime) * 100) / 100;

  const revenuePerRentalDay = rentalDaysMtd > 0 ? Math.round((revenueMtd / rentalDaysMtd) * 100) / 100 : 0;
  const costPerRentalDay = rentalDaysMtd > 0 ? Math.round((totalAccountingCostsMtd / rentalDaysMtd) * 100) / 100 : 0;
  const totalSpanDays = rentalDaysLifetime + downtimeDaysLifetime;
  const utilizationRate = totalSpanDays > 0 ? Math.round((rentalDaysLifetime / totalSpanDays) * 100) : 0;
  const roi = purchasePrice > 0 ? Math.round((accountingProfitLifetime / purchasePrice) * 100) : 0;

  const activePolicy = policyRows[0] || null;
  const regCompliance = complianceRows.find((c) => String(c.category || '').toLowerCase().includes('reg')) || null;

  return {
    vehicle,
    compliance: {
      policyNumber: activePolicy?.policy_number || '',
      insurerName: activePolicy?.insurer_name || '',
      insuranceExpiry: toIsoDate(activePolicy?.expiry_date) || vehicle.insuranceExpiry || '',
      registrationExpiry: toIsoDate(regCompliance?.expiry_date) || vehicle.registrationExpiry || '',
      hasActivePolicy: Boolean(activePolicy)
    },
    rentals,
    driverHistory,
    maintenanceRecords,
    documents,
    expenses: {
      totalExpenses,
      items: expensesItems
    },
    profitability: {
      revenueMtd: Math.round(revenueMtd * 100) / 100,
      revenueLifetime: Math.round(revenueLifetime * 100) / 100,
      operatingExpensesMtd: Math.round(operatingExpensesMtd * 100) / 100,
      operatingExpensesLifetime: Math.round(operatingExpensesLifetime * 100) / 100,
      insuranceCostMtd: Math.round(insuranceCostMtd * 100) / 100,
      insuranceCostLifetime: Math.round(insuranceCostLifetime * 100) / 100,
      maintenanceCostMtd,
      maintenanceCostLifetime,
      repairsCostMtd: Math.round(repairsCostMtd * 100) / 100,
      repairsCostLifetime: Math.round(repairsCostLifetime * 100) / 100,
      financingCostMtd,
      financingCostLifetime,
      depreciationCostMtd,
      depreciationCostLifetime,
      rentalDaysMtd,
      downtimeDaysMtd,
      rentalDaysLifetime,
      downtimeDaysLifetime,
      revenuePerRentalDay,
      costPerRentalDay,
      cashFlowMtd,
      cashFlowLifetime,
      operatingProfitMtd,
      operatingProfitLifetime,
      accountingProfitMtd,
      accountingProfitLifetime,
      roi,
      utilizationRate
    }
  };
}

module.exports = {
  getAllVehicles,
  getVehicleById,
  getVehicleDetails,
  createVehicle,
  updateVehicle,
  deleteVehicle
};
