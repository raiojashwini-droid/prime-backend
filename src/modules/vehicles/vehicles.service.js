const prisma = require('../../config/prisma');

const CAR_IMAGES = {
  Toyota: 'https://images.unsplash.com/photo-1621007947382-bb3c3994e3fb?w=400&auto=format&fit=crop&q=80',
  Honda: 'https://images.unsplash.com/photo-1590362891991-f776e747a588?w=400&auto=format&fit=crop&q=80',
  Hyundai: 'https://images.unsplash.com/photo-1503376780353-7e6692767b70?w=400&auto=format&fit=crop&q=80',
  Chevrolet: 'https://images.unsplash.com/photo-1552519507-da3b142c6e3d?w=400&auto=format&fit=crop&q=80',
  Tesla: 'https://images.unsplash.com/photo-1560958089-b8a1929cea89?w=400&auto=format&fit=crop&q=80',
  Ford: 'https://images.unsplash.com/photo-1583121274602-3e2820c69888?w=400&auto=format&fit=crop&q=80',
  BMW: 'https://images.unsplash.com/photo-1555215695-3004980ad54e?w=400&auto=format&fit=crop&q=80'
};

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
  if (data.dailyRate !== undefined && data.dailyRate !== '') meta.dailyRate = Number(data.dailyRate) || 65;
  if (data.insuranceExpiry !== undefined) meta.insuranceExpiry = data.insuranceExpiry;
  if (data.registrationExpiry !== undefined) meta.registrationExpiry = data.registrationExpiry;
  if (data.notes !== undefined) meta.notes = data.notes;
  if (data.driver !== undefined) meta.assignedDriver = data.driver;
  if (data.displayStatus !== undefined) meta.displayStatus = data.displayStatus;
  if (data.mappedDbStatus !== undefined) meta.mappedDbStatus = data.mappedDbStatus;

  return JSON.stringify(meta);
}

function formatVehicle(v, configuredStatuses = []) {
  const activeRental = v.rentals && v.rentals[0];
  const meta = parseFinancingMeta(v.financing_details);
  const driverName = activeRental?.drivers
    ? `${activeRental.drivers.first_name} ${activeRental.drivers.last_name}`
    : (meta.assignedDriver || 'Unassigned');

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
    color: v.color || 'White',
    mileage: `${(v.mileage || 0).toLocaleString()} mi`,
    rawMileage: v.mileage || 0,
    vin: v.vin,
    purchaseDate: purchaseDateStr,
    purchasePrice: v.purchase_price !== null && v.purchase_price !== undefined ? Number(v.purchase_price) : 28500,
    location: v.location || 'JFK Airport Fleet Hub',
    depotLocation: v.location || 'JFK Airport Fleet Hub',
    financingType: meta.financingType || 'Financed (Bank Loan)',
    lenderName: meta.lenderName ?? '',
    loanAmount: meta.loanAmount ?? '',
    monthlyPayment: meta.monthlyPayment ?? '',
    loanTermMonths: meta.loanTermMonths ?? '',
    insuranceExpiry: meta.insuranceExpiry || '2026-11-15',
    registrationExpiry: meta.registrationExpiry || '2026-10-30',
    notes: meta.notes ?? '',
    image: CAR_IMAGES[v.make] || CAR_IMAGES.Toyota,
    dailyRate: activeRental ? Math.round(Number(activeRental.weekly_rate) / 7) : (Number(meta.dailyRate) || 65)
  };
}

async function getAllVehicles() {
  const [list, configuredStatuses, activeRentals, drivers] = await Promise.all([
    prisma.vehicles.findMany({
      where: { archived_at: null },
      orderBy: { id: 'asc' }
    }),
    getConfiguredVehicleStatuses(),
    prisma.rentals.findMany({ where: { status: 'active' } }).catch(() => []),
    prisma.drivers.findMany().catch(() => [])
  ]);

  const driverMap = new Map(drivers.map((d) => [String(d.id), d]));

  const rentalsByVehicle = new Map();
  for (const r of activeRentals) {
    const d = r.driver_id ? driverMap.get(String(r.driver_id)) || null : null;
    rentalsByVehicle.set(String(r.vehicle_id), [{ ...r, drivers: d }]);
  }

  return list.map((v) => {
    const vRentals = rentalsByVehicle.get(String(v.id)) || [];
    return formatVehicle({ ...v, rentals: vRentals }, configuredStatuses);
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

  // Safely resolve active rental & driver without relational join crashes
  const activeRental = await prisma.rentals.findFirst({
    where: { vehicle_id: v.id, status: 'active' }
  }).catch(() => null);

  let driver = null;
  if (activeRental && activeRental.driver_id) {
    driver = await prisma.drivers.findFirst({
      where: { id: activeRental.driver_id }
    }).catch(() => null);
  }

  return formatVehicle(
    {
      ...v,
      rentals: activeRental ? [{ ...activeRental, drivers: driver }] : []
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

module.exports = {
  getAllVehicles,
  getVehicleById,
  createVehicle,
  updateVehicle,
  deleteVehicle
};
