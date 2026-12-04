const prisma = require('../../config/prisma');
const db = require('../../config/db');
const { REVERSED_STATUSES, getDriverLedgerBalanceMap } = require('../accounting/ledgerBalance.helper');

function safeFormatDate(d, fallback = '') {
  if (!d) return fallback;
  if (typeof d === 'string') return d.split('T')[0];
  if (d instanceof Date && !isNaN(d.getTime())) return d.toISOString().split('T')[0];
  try {
    const parsed = new Date(d);
    if (!isNaN(parsed.getTime())) return parsed.toISOString().split('T')[0];
  } catch (err) {}
  return fallback;
}

function parseVehicleMeta(raw) {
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

function getVehicleAssignedDriverName(v) {
  const meta = parseVehicleMeta(v?.financing_details);
  const name = (meta.assignedDriver || '').trim();
  return name && name.toLowerCase() !== 'unassigned' ? name : null;
}

async function resolveTargetVehicle(targetInput) {
  const raw = String(targetInput || '').trim();
  if (!raw || raw.toLowerCase() === 'unassigned') return null;

  const plateMatch = raw.match(/\(([^)]+)\)\s*$/);
  if (plateMatch) {
    const plate = plateMatch[1].trim();
    const byPlate = await prisma.vehicles.findFirst({
      where: { plate, archived_at: null }
    }).catch(() => null);
    if (byPlate) return byPlate;
  }

  if (raw.toUpperCase().startsWith('VEH-')) {
    const numId = parseInt(raw.toUpperCase().replace('VEH-', ''), 10);
    if (!isNaN(numId)) {
      const byId = await prisma.vehicles.findFirst({
        where: { id: BigInt(numId), archived_at: null }
      }).catch(() => null);
      if (byId) return byId;
    }
  }

  const byExactPlate = await prisma.vehicles.findFirst({
    where: { plate: raw.toUpperCase(), archived_at: null }
  }).catch(() => null);
  if (byExactPlate) return byExactPlate;

  const allActive = await prisma.vehicles.findMany({
    where: { archived_at: null },
    orderBy: { id: 'asc' }
  }).catch(() => []);
  const targetLower = raw.toLowerCase();
  return allActive.find((v) => `${v.make} ${v.model}`.trim().toLowerCase() === targetLower) || null;
}

async function syncDriverVehicleAssignment(driverId, newDriverName, targetVehicleInput, previousDriverName = null) {
  if (targetVehicleInput === undefined) return;

  const trimmedTarget = String(targetVehicleInput || '').trim();
  const isUnassigning = !trimmedTarget || trimmedTarget.toLowerCase() === 'unassigned';
  const matchNames = new Set(
    [newDriverName, previousDriverName]
      .map((n) => (n || '').trim().toLowerCase())
      .filter(Boolean)
  );

  const activeVehicles = await prisma.vehicles.findMany({
    where: { archived_at: null }
  }).catch(() => []);

  const targetVehicle = isUnassigning ? null : await resolveTargetVehicle(trimmedTarget);

  if (!isUnassigning && !targetVehicle) {
    const err = new Error(`Selected vehicle "${trimmedTarget}" was not found in active fleet.`);
    err.status = 404;
    throw err;
  }

  if (targetVehicle) {
    const activeRentalOnTarget = await prisma.rentals.findFirst({
      where: { vehicle_id: targetVehicle.id, status: 'active' }
    }).catch(() => null);

    if (activeRentalOnTarget && String(activeRentalOnTarget.driver_id) !== String(driverId)) {
      const err = new Error(`Vehicle "${targetVehicle.make} ${targetVehicle.model} (${targetVehicle.plate})" is currently rented to another driver.`);
      err.status = 409;
      throw err;
    }

    const currentAssigned = getVehicleAssignedDriverName(targetVehicle);
    if (currentAssigned && !matchNames.has(currentAssigned.toLowerCase())) {
      const err = new Error(`Vehicle "${targetVehicle.make} ${targetVehicle.model} (${targetVehicle.plate})" is already assigned to ${currentAssigned}.`);
      err.status = 409;
      throw err;
    }
  }

  // Clear stale assignment from other vehicles previously assigned to this driver
  for (const v of activeVehicles) {
    if (targetVehicle && v.id === targetVehicle.id) continue;
    const assignedName = getVehicleAssignedDriverName(v);
    if (assignedName && matchNames.has(assignedName.toLowerCase())) {
      const meta = parseVehicleMeta(v.financing_details);
      meta.assignedDriver = 'Unassigned';
      await prisma.vehicles.update({
        where: { id: v.id },
        data: { financing_details: JSON.stringify(meta), updated_at: new Date() }
      });
    }
  }

  // Assign target vehicle (or keep updated driver name if name changed)
  if (targetVehicle) {
    const meta = parseVehicleMeta(targetVehicle.financing_details);
    meta.assignedDriver = newDriverName;
    await prisma.vehicles.update({
      where: { id: targetVehicle.id },
      data: { financing_details: JSON.stringify(meta), updated_at: new Date() }
    });
  }
}

async function postOpeningBalanceCharge(driverId, driverName, amount) {
  const numAmt = Number(amount);
  if (!driverId || isNaN(numAmt) || numAmt <= 0) return;

  const latestRental = await db('rentals')
    .where({ driver_id: Number(driverId) })
    .orderBy('id', 'desc')
    .first()
    .catch(() => null);

  await db('ledger_entries').insert({
    driver_id: Number(driverId),
    rental_id: latestRental ? Number(latestRental.id) : null,
    entry_type: 'charge',
    amount: Math.round(numAmt * 100) / 100,
    category: 'Opening Balance',
    description: `Initial opening balance for ${driverName || 'Driver'}`,
    status: 'Posted',
    driver_name: driverName || '',
    rental_code: latestRental?.contract_no || '',
    entry_date: new Date().toISOString().split('T')[0],
    metadata: JSON.stringify({ source: 'driver_onboarding_opening_balance' })
  });
}

function formatDriver(d) {
  const activeRental = d.rentals && d.rentals[0];
  const linkedVehicle = activeRental?.vehicles || d.assignedVehicle || null;
  const vehicleName = linkedVehicle
    ? `${linkedVehicle.make} ${linkedVehicle.model} (${linkedVehicle.plate})`
    : 'Unassigned';
  const resolvedVehicleId = linkedVehicle
    ? `VEH-${String(Number(linkedVehicle.id)).padStart(3, '0')}`
    : null;

  const statusMap = {
    active: 'Active',
    pending: 'Pending',
    suspended: 'Suspended',
    inactive: 'Inactive'
  };

  const idNum = Number(d.id);
  const formattedId = `DRV-${String(idNum + 100).padStart(3, '0')}`;

  let meta = {};
  if (d.notes) {
    try {
      meta = JSON.parse(d.notes);
    } catch (e) {
      meta = { notes: d.notes };
    }
  }

  const fullName = [d.first_name, d.last_name].filter(Boolean).join(' ').trim();

  return {
    id: formattedId,
    dbId: idNum,
    name: fullName || d.first_name || 'Driver',
    firstName: d.first_name,
    lastName: d.last_name || '',
    phone: d.phone,
    email: d.email,
    license: d.license_number,
    licenseExpiry: safeFormatDate(d.license_expiry, ''),
    licenseState: d.license_state || '',
    vehicle: vehicleName,
    vehicleId: resolvedVehicleId,
    status: statusMap[d.status] || 'Active',
    balance: d.ledgerBalance !== undefined ? Number(d.ledgerBalance) : (Number(d.balance) || 0),
    depositHeld: Number(d.deposit_held || 0),
    address: meta.address || '',
    dob: meta.dob || '',
    joiningDate: meta.joiningDate || meta.startDate || safeFormatDate(d.created_at, ''),
    startDate: meta.startDate || meta.joiningDate || safeFormatDate(d.created_at, ''),
    emergencyContact: meta.emergencyContact || '',
    rating: meta.rating !== undefined && meta.rating !== null ? Number(meta.rating) : null,
    tripsCount: meta.tripsCount !== undefined && meta.tripsCount !== null ? Number(meta.tripsCount) : 0,
    avatar: meta.avatar || '',
    salaryRate: meta.salaryRate || '',
    notes: meta.notes || (typeof d.notes === 'string' && !d.notes.startsWith('{') ? d.notes : '')
  };
}

async function getAllDrivers() {
  const drivers = await prisma.drivers.findMany({
    where: { archived_at: null },
    orderBy: { id: 'desc' }
  });

  const activeRentals = await prisma.rentals.findMany({
    where: { status: 'active' }
  }).catch(() => []);

  const vehicles = await prisma.vehicles.findMany({
    where: { archived_at: null },
    orderBy: { id: 'asc' }
  }).catch(() => []);
  const vehicleMap = new Map(vehicles.map((v) => [String(v.id), v]));

  const rentalsByDriver = new Map();
  for (const r of activeRentals) {
    const v = r.vehicle_id ? vehicleMap.get(String(r.vehicle_id)) || null : null;
    rentalsByDriver.set(String(r.driver_id), [{ ...r, vehicles: v }]);
  }

  const assignedVehicleByDriverName = new Map();
  for (const v of vehicles) {
    const assignedName = getVehicleAssignedDriverName(v);
    if (assignedName) {
      const key = assignedName.toLowerCase();
      if (!assignedVehicleByDriverName.has(key)) {
        assignedVehicleByDriverName.set(key, v);
      }
    }
  }

  const balanceMap = await getDriverLedgerBalanceMap(drivers.map((d) => Number(d.id)));

  return drivers.map((d) => {
    const driverRentals = rentalsByDriver.get(String(d.id)) || [];
    const fullName = [d.first_name, d.last_name].filter(Boolean).join(' ').trim().toLowerCase();
    const assignedVehicle = driverRentals.length === 0 ? (assignedVehicleByDriverName.get(fullName) || null) : null;
    const ledgerBalance = balanceMap.get(Number(d.id))?.netBalance ?? 0;
    return formatDriver({ ...d, rentals: driverRentals, assignedVehicle, ledgerBalance });
  });
}

async function findDriverEntity(id) {
  if (!id) return null;
  const strId = String(id).trim();

  let d = null;

  // 1. DRV-xxx pattern
  if (strId.toUpperCase().startsWith('DRV-')) {
    const numPart = parseInt(strId.toUpperCase().replace('DRV-', ''), 10);
    if (!isNaN(numPart)) {
      const offsetId = numPart - 100;
      if (offsetId > 0) {
        d = await prisma.drivers.findFirst({
          where: { id: BigInt(offsetId) }
        }).catch(() => null);
      }
      if (!d) {
        d = await prisma.drivers.findFirst({
          where: { id: BigInt(numPart) }
        }).catch(() => null);
      }
    }
  }

  // 2. Direct numeric ID
  if (!d && !isNaN(Number(strId))) {
    d = await prisma.drivers.findFirst({
      where: { id: BigInt(strId) }
    }).catch(() => null);
  }

  // 3. By license number or email
  if (!d) {
    d = await prisma.drivers.findFirst({
      where: {
        OR: [
          { license_number: strId },
          { email: strId }
        ]
      }
    }).catch(() => null);
  }

  if (!d) return null;

  // Safely find active rental & vehicle without relational join crashes
  const activeRental = await prisma.rentals.findFirst({
    where: { driver_id: d.id, status: 'active' }
  }).catch(() => null);

  let vehicle = null;
  if (activeRental && activeRental.vehicle_id) {
    vehicle = await prisma.vehicles.findFirst({
      where: { id: activeRental.vehicle_id }
    }).catch(() => null);
  }

  let assignedVehicle = null;
  if (!activeRental) {
    const fullNameLower = [d.first_name, d.last_name].filter(Boolean).join(' ').trim().toLowerCase();
    const activeVehicles = await prisma.vehicles.findMany({
      where: { archived_at: null },
      orderBy: { id: 'asc' }
    }).catch(() => []);
    assignedVehicle = activeVehicles.find((v) => {
      const assigned = getVehicleAssignedDriverName(v);
      return assigned && assigned.toLowerCase() === fullNameLower;
    }) || null;
  }

  return {
    ...d,
    rentals: activeRental ? [{ ...activeRental, vehicles: vehicle }] : [],
    assignedVehicle
  };
}

async function getDriverById(id) {
  const d = await findDriverEntity(id);

  if (!d) {
    const err = new Error('Driver not found');
    err.status = 404;
    throw err;
  }

  const balanceMap = await getDriverLedgerBalanceMap([Number(d.id)]);
  const ledgerBalance = balanceMap.get(Number(d.id))?.netBalance ?? 0;

  return formatDriver({ ...d, ledgerBalance });
}

async function createDriver(data) {
  const names = (data.name || '').trim().split(/\s+/).filter(Boolean);
  const firstName = data.firstName || names[0] || 'Driver';
  const lastName = data.lastName !== undefined ? data.lastName : (names.slice(1).join(' ') || '');
  const fullName = [firstName, lastName].filter(Boolean).join(' ').trim();

  const statusMap = {
    Active: 'active',
    Inactive: 'inactive',
    Suspended: 'suspended',
    'Pending Review': 'pending',
    pending: 'pending',
    active: 'active',
    inactive: 'inactive',
    suspended: 'suspended'
  };

  const statusVal = statusMap[data.status] || 'active';
  const cleanLicense = (data.license || `DL-NY-${Date.now().toString().slice(-7)}`).trim().toUpperCase();
  const cleanEmail = (data.email || `driver${Date.now()}@primeroute.io`).trim().toLowerCase();

  const metaData = {
    address: data.address || '',
    dob: data.dob || '',
    joiningDate: data.joiningDate || data.startDate || new Date().toISOString().split('T')[0],
    startDate: data.startDate || data.joiningDate || new Date().toISOString().split('T')[0],
    emergencyContact: data.emergencyContact || '',
    salaryRate: data.salaryRate || '',
    rating: data.rating !== undefined && data.rating !== null && data.rating !== '' ? Number(data.rating) : null,
    tripsCount: data.tripsCount !== undefined && data.tripsCount !== null ? Number(data.tripsCount) : 0,
    avatar: data.avatar || '',
    notes: data.notes || ''
  };
  const notesJson = JSON.stringify(metaData);

  // If a driver with the same license or email already exists in DB, unarchive and update
  const existing = await prisma.drivers.findFirst({
    where: {
      OR: [
        { license_number: cleanLicense },
        { email: cleanEmail }
      ]
    }
  });

  if (existing) {
    const openingBalance = data.balance !== undefined && !isNaN(parseFloat(data.balance)) ? parseFloat(data.balance) : 0;
    const updated = await prisma.drivers.update({
      where: { id: existing.id },
      data: {
        first_name: firstName,
        last_name: lastName,
        phone: data.phone || existing.phone,
        email: cleanEmail,
        license_number: cleanLicense,
        license_state: data.licenseState || data.state || existing.license_state || 'NY',
        license_expiry: data.licenseExpiry ? new Date(data.licenseExpiry) : (existing.license_expiry || new Date('2026-12-31')),
        status: statusVal,
        balance: 0.00,
        deposit_held: data.depositHeld !== undefined && !isNaN(parseFloat(data.depositHeld)) ? parseFloat(data.depositHeld) : existing.deposit_held,
        notes: notesJson,
        archived_at: null
      }
    });
    if (data.vehicle !== undefined || data.vehicleId !== undefined) {
      await syncDriverVehicleAssignment(updated.id, fullName, data.vehicle ?? data.vehicleId);
    }
    if (openingBalance > 0) {
      await postOpeningBalanceCharge(updated.id, fullName, openingBalance);
    }
    return getDriverById(Number(updated.id));
  }

  const openingBalance = data.balance !== undefined && !isNaN(parseFloat(data.balance)) ? parseFloat(data.balance) : 0;
  const created = await prisma.drivers.create({
    data: {
      first_name: firstName,
      last_name: lastName,
      phone: data.phone || '+1 (555) 000-0000',
      email: cleanEmail,
      license_number: cleanLicense,
      license_state: data.licenseState || data.state || 'NY',
      license_expiry: data.licenseExpiry ? new Date(data.licenseExpiry) : new Date('2026-12-31'),
      status: statusVal,
      balance: 0.00,
      deposit_held: data.depositHeld !== undefined && !isNaN(parseFloat(data.depositHeld)) ? parseFloat(data.depositHeld) : 500.00,
      notes: notesJson
    }
  });

  if (data.vehicle !== undefined || data.vehicleId !== undefined) {
    await syncDriverVehicleAssignment(created.id, fullName, data.vehicle ?? data.vehicleId);
  }
  if (openingBalance > 0) {
    await postOpeningBalanceCharge(created.id, fullName, openingBalance);
  }

  return getDriverById(Number(created.id));
}

async function updateDriver(id, updates) {
  const driver = await findDriverEntity(id);
  if (!driver) {
    const err = new Error('Driver not found');
    err.status = 404;
    throw err;
  }

  const previousFullName = [driver.first_name, driver.last_name].filter(Boolean).join(' ').trim();

  const statusMap = {
    Active: 'active',
    Inactive: 'inactive',
    Suspended: 'suspended',
    'Pending Review': 'pending',
    pending: 'pending',
    active: 'active',
    inactive: 'inactive',
    suspended: 'suspended'
  };

  const dataToUpdate = {};
  if (updates.name) {
    const names = updates.name.trim().split(/\s+/).filter(Boolean);
    dataToUpdate.first_name = names[0] || 'Driver';
    dataToUpdate.last_name = names.slice(1).join(' ') || '';
  }
  if (updates.firstName) dataToUpdate.first_name = updates.firstName.trim();
  if (updates.lastName !== undefined) dataToUpdate.last_name = String(updates.lastName).trim();
  if (updates.phone !== undefined) dataToUpdate.phone = updates.phone;
  if (updates.email) dataToUpdate.email = updates.email.trim().toLowerCase();
  if (updates.license) dataToUpdate.license_number = updates.license.trim().toUpperCase();
  if (updates.licenseState) dataToUpdate.license_state = updates.licenseState;
  if (updates.licenseExpiry) {
    const parsedExp = new Date(updates.licenseExpiry);
    if (!isNaN(parsedExp.getTime())) dataToUpdate.license_expiry = parsedExp;
  }
  if (updates.status) {
    dataToUpdate.status = statusMap[updates.status] || 'active';
  }
  if (updates.depositHeld !== undefined) {
    const parsedDep = parseFloat(updates.depositHeld);
    if (!isNaN(parsedDep)) dataToUpdate.deposit_held = parsedDep;
  }

  // Preserve & merge metadata into notes JSON
  let existingMeta = {};
  if (driver.notes) {
    try {
      existingMeta = JSON.parse(driver.notes);
    } catch (e) {
      existingMeta = { notes: driver.notes };
    }
  }

  const mergedMeta = {
    ...existingMeta,
    address: updates.address !== undefined ? updates.address : (existingMeta.address || ''),
    dob: updates.dob !== undefined ? updates.dob : (existingMeta.dob || ''),
    joiningDate: updates.joiningDate || updates.startDate || existingMeta.joiningDate || '',
    startDate: updates.startDate || updates.joiningDate || existingMeta.startDate || '',
    emergencyContact: updates.emergencyContact !== undefined ? updates.emergencyContact : (existingMeta.emergencyContact || ''),
    salaryRate: updates.salaryRate !== undefined ? updates.salaryRate : (existingMeta.salaryRate || ''),
    avatar: updates.avatar !== undefined ? updates.avatar : (existingMeta.avatar || ''),
    rating: updates.rating !== undefined
      ? (updates.rating === null || updates.rating === '' ? null : Number(updates.rating))
      : (existingMeta.rating ?? null),
    tripsCount: updates.tripsCount !== undefined ? Number(updates.tripsCount) : (existingMeta.tripsCount || 0),
    notes: updates.notes !== undefined ? updates.notes : (existingMeta.notes || '')
  };

  dataToUpdate.notes = JSON.stringify(mergedMeta);
  dataToUpdate.updated_at = new Date();

  const updatedFirstName = dataToUpdate.first_name !== undefined ? dataToUpdate.first_name : driver.first_name;
  const updatedLastName = dataToUpdate.last_name !== undefined ? dataToUpdate.last_name : driver.last_name;
  const newFullName = [updatedFirstName, updatedLastName].filter(Boolean).join(' ').trim();

  // Sync vehicle assignment before/alongside driver update so 409 conflicts reject cleanly
  if (updates.vehicle !== undefined || updates.vehicleId !== undefined) {
    await syncDriverVehicleAssignment(driver.id, newFullName, updates.vehicle ?? updates.vehicleId, previousFullName);
  } else if (previousFullName !== newFullName && driver.assignedVehicle) {
    const meta = parseVehicleMeta(driver.assignedVehicle.financing_details);
    meta.assignedDriver = newFullName;
    await prisma.vehicles.update({
      where: { id: driver.assignedVehicle.id },
      data: { financing_details: JSON.stringify(meta), updated_at: new Date() }
    });
  }

  await prisma.drivers.update({
    where: { id: driver.id },
    data: dataToUpdate
  });

  return getDriverById(Number(driver.id));
}

async function deleteDriver(id) {
  const driver = await findDriverEntity(id);
  if (driver) {
    try {
      // 1. Find all rentals for this driver and clean up their child records
      const driverRentals = await prisma.rentals.findMany({
        where: { driver_id: driver.id },
        select: { id: true }
      });
      const rentalIds = driverRentals.map((r) => r.id);

      if (rentalIds.length > 0) {
        await prisma.rental_signatures.deleteMany({ where: { rental_id: { in: rentalIds } } }).catch(() => {});
        await prisma.rental_amendments.deleteMany({ where: { rental_id: { in: rentalIds } } }).catch(() => {});
        await prisma.expenses.deleteMany({ where: { rental_id: { in: rentalIds } } }).catch(() => {});
        await prisma.inspections.deleteMany({ where: { rental_id: { in: rentalIds } } }).catch(() => {});
        await prisma.invoices.deleteMany({ where: { rental_id: { in: rentalIds } } }).catch(() => {});
        await prisma.accidents.deleteMany({ where: { rental_id: { in: rentalIds } } }).catch(() => {});
        await prisma.rentals.deleteMany({ where: { id: { in: rentalIds } } }).catch(() => {});
      }

      await prisma.documents.deleteMany({ where: { driver_id: driver.id } }).catch(() => {});
      await prisma.employee_paperwork.deleteMany({ where: { driver_id: driver.id } }).catch(() => {});
      await prisma.invoices.deleteMany({ where: { driver_id: driver.id } }).catch(() => {});
      await prisma.ledger_entries.deleteMany({ where: { driver_id: driver.id } }).catch(() => {});
      await prisma.tolls_tickets.deleteMany({ where: { driver_id: driver.id } }).catch(() => {});
      await prisma.vehicle_assignments.deleteMany({ where: { driver_id: driver.id } }).catch(() => {});
      await prisma.accidents.deleteMany({ where: { driver_id: driver.id } }).catch(() => {});

      // Permanently remove row from MySQL drivers table
      await prisma.drivers.delete({
        where: { id: driver.id }
      });
      return { success: true, message: 'Driver permanently removed from database' };
    } catch (err) {
      console.warn('Cascade delete encountered constraint, forcing direct delete:', err?.message);
      try {
        await prisma.$executeRawUnsafe('SET FOREIGN_KEY_CHECKS = 0');
        await prisma.$executeRawUnsafe(`DELETE FROM drivers WHERE id = ${driver.id}`);
        await prisma.$executeRawUnsafe('SET FOREIGN_KEY_CHECKS = 1');
        return { success: true, message: 'Driver permanently removed from database' };
      } catch (rawErr) {
        console.error('Raw deleteDriver error:', rawErr);
        throw rawErr;
      }
    }
  }

  return { success: true, message: 'Driver already removed or not found' };
}

const DOC_BADGE_COLORS = {
  license: 'bg-blue-50 text-blue-700 border-blue-200',
  medical: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  background: 'bg-purple-50 text-purple-700 border-purple-200',
  tax: 'bg-amber-50 text-amber-700 border-amber-200',
  bank: 'bg-cyan-50 text-cyan-700 border-cyan-200',
  contract: 'bg-indigo-50 text-indigo-700 border-indigo-200'
};

function parseJsonSafe(raw, fallback = {}) {
  if (!raw) return fallback;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

/**
 * Retrieve 100% live MySQL-backed details for all 9 tabs of DriverDetailsModal & DriverStatementModal.
 */
async function getDriverDetails(id) {
  const driverEntity = await findDriverEntity(id);
  if (!driverEntity) {
    const err = new Error(`Driver "${id}" not found`);
    err.status = 404;
    throw err;
  }

  const balanceMap = await getDriverLedgerBalanceMap([Number(driverEntity.id)]);
  const driver = formatDriver({
    ...driverEntity,
    ledgerBalance: balanceMap.get(Number(driverEntity.id))?.netBalance ?? 0
  });
  const dId = Number(driver.dbId);

  const rentalRows = await db('rentals')
    .leftJoin('vehicles', 'rentals.vehicle_id', 'vehicles.id')
    .where('rentals.driver_id', dId)
    .select(
      'rentals.*',
      'vehicles.make as vehicle_make',
      'vehicles.model as vehicle_model',
      'vehicles.plate as vehicle_plate'
    )
    .orderBy('rentals.start_date', 'desc')
    .catch(() => []);

  const rentalIds = rentalRows.map((r) => Number(r.id)).filter(Boolean);

  const [
    signatureRows,
    ledgerRows,
    inspectionRows,
    accidentRows,
    claimRows,
    tollRows,
    documentRows
  ] = await Promise.all([
    rentalIds.length > 0
      ? db('rental_signatures').whereIn('rental_id', rentalIds).catch(() => [])
      : Promise.resolve([]),
    db('ledger_entries')
      .where(function () {
        this.where('driver_id', dId);
        if (rentalIds.length > 0) this.orWhereIn('rental_id', rentalIds);
      })
      .orderBy('entry_date', 'asc')
      .orderBy('id', 'asc')
      .catch(() => []),
    db('inspections')
      .leftJoin('vehicles', 'inspections.vehicle_id', 'vehicles.id')
      .select(
        'inspections.*',
        'vehicles.make as vehicle_make',
        'vehicles.model as vehicle_model',
        'vehicles.plate as vehicle_plate'
      )
      .orderBy('inspections.inspection_date', 'desc')
      .catch(() => []),
    db('accidents')
      .leftJoin('vehicles', 'accidents.vehicle_id', 'vehicles.id')
      .where(function () {
        this.where('accidents.driver_id', dId);
        if (rentalIds.length > 0) this.orWhereIn('accidents.rental_id', rentalIds);
      })
      .select(
        'accidents.*',
        'vehicles.make as vehicle_make',
        'vehicles.model as vehicle_model',
        'vehicles.plate as vehicle_plate'
      )
      .orderBy('accidents.accident_date', 'desc')
      .catch(() => []),
    db('insurance_claims').catch(() => []),
    db('tolls_tickets')
      .where(function () {
        this.where('driver_id', dId);
        if (rentalIds.length > 0) this.orWhereIn('rental_id', rentalIds);
      })
      .orderBy('violation_date', 'desc')
      .catch(() => []),
    db('documents')
      .where(function () {
        this.where('driver_id', dId);
        if (rentalIds.length > 0) this.orWhereIn('rental_id', rentalIds);
      })
      .orderBy('created_at', 'desc')
      .catch(() => [])
  ]);

  // Rentals (Tab 2) & Contracts (Tab 8)
  const paidByRental = new Map();
  for (const le of ledgerRows) {
    if (le.entry_type === 'payment' && le.rental_id) {
      const rid = Number(le.rental_id);
      paidByRental.set(rid, (paidByRental.get(rid) || 0) + Number(le.amount || 0));
    }
  }

  const rentals = rentalRows.map((r) => {
    const vehicleLabel = r.vehicle_make && r.vehicle_model
      ? `${r.vehicle_make} ${r.vehicle_model}${r.vehicle_plate ? ` (${r.vehicle_plate})` : ''}`
      : (r.vehicle_id ? `Vehicle #${r.vehicle_id}` : 'Unassigned');
    const weeklyRate = Number(r.weekly_rate || 0);
    const paid = paidByRental.get(Number(r.id)) || 0;
    const start = r.start_date ? new Date(r.start_date) : null;
    const end = r.end_date ? new Date(r.end_date) : new Date();
    const days = start && !Number.isNaN(start.getTime()) ? Math.max(1, Math.round((end - start) / 86400000)) : 0;
    const estimatedTotal = Math.round((weeklyRate / 7) * days * 100) / 100;

    return {
      id: r.contract_no || `RNT-${String(r.id).padStart(3, '0')}`,
      rawId: Number(r.id),
      vehicle: vehicleLabel,
      startDate: safeFormatDate(r.start_date, '—'),
      endDate: r.end_date ? safeFormatDate(r.end_date, '—') : 'Ongoing',
      rentalType: 'Commercial Lease',
      weeklyRate,
      totalAmount: paid > 0 ? paid : estimatedTotal,
      depositAmount: Number(r.deposit_amount || 0),
      status: r.status ? r.status.charAt(0).toUpperCase() + r.status.slice(1).toLowerCase() : 'Active'
    };
  });

  const sigByRental = new Map();
  for (const s of signatureRows) {
    if (s.signer_role === 'driver') {
      sigByRental.set(Number(s.rental_id), s);
    }
  }

  const contracts = rentalRows.map((r) => {
    const sig = sigByRental.get(Number(r.id));
    const statusLower = String(r.status || '').toLowerCase();
    const statusLabel = statusLower === 'active'
      ? 'Active Contract'
      : statusLower === 'completed'
        ? 'Completed'
        : (r.status || 'Draft');
    return {
      id: r.contract_no || `CTR-${String(r.id).padStart(3, '0')}`,
      title: r.vehicle_make && r.vehicle_model
        ? `Commercial Fleet Lease — ${r.vehicle_make} ${r.vehicle_model}`
        : `Commercial Fleet Lease Contract #${r.id}`,
      startDate: safeFormatDate(r.start_date, '—'),
      endDate: r.end_date ? safeFormatDate(r.end_date, '—') : 'Ongoing',
      terms: r.terms || `Weekly Lease ($${Number(r.weekly_rate || 0).toFixed(2)}/wk), $${Number(r.deposit_amount || 0).toFixed(2)} Security Deposit.`,
      insuranceCoverage: 'Fleet Commercial Auto Coverage',
      signedDate: sig?.signed_at ? safeFormatDate(sig.signed_at, '—') : safeFormatDate(r.start_date, '—'),
      status: statusLabel,
      digitalSignature: sig?.signature_data || (statusLower === 'active' || statusLower === 'completed' ? `${driver.name} (On File)` : 'Pending Signature')
    };
  });

  // Payments (Tab 3) & Running Balance Statement
  const payments = ledgerRows
    .filter((le) => le.entry_type === 'payment')
    .slice()
    .reverse()
    .map((le) => ({
      id: `PAY-${String(le.id).padStart(4, '0')}`,
      date: safeFormatDate(le.entry_date || le.created_at, '—'),
      amount: Number(le.amount || 0),
      paymentMethod: le.payment_method ? String(le.payment_method).replace(/_/g, ' ') : 'Bank Transfer',
      invoiceRef: le.reference_no || (le.invoice_id ? `INV-${le.invoice_id}` : `LED-${le.id}`),
      category: le.category || 'Rental Payment',
      status: le.status || 'Cleared',
      notes: le.notes || ''
    }));

  // Build Statement Items chronologically from active ledger_entries
  let runningBal = 0;
  const statementItems = ledgerRows.map((le) => {
    const amt = Number(le.amount || 0);
    const type = le.entry_type;
    const statusStr = String(le.status || '').trim();
    const isReversed = REVERSED_STATUSES.has(statusStr) || type === 'reversal';

    let debit = 0;
    let credit = 0;
    let deposit = 0;
    let refund = 0;
    let typeLabel = le.category || type;

    if (isReversed) {
      typeLabel = type === 'reversal' ? (le.category || 'Reversal Audit') : `${typeLabel} (${statusStr})`;
    } else if (type === 'charge') {
      debit = amt;
      runningBal += amt;
      typeLabel = le.category || 'Charge';
    } else if (type === 'payment') {
      if (!statusStr || statusStr === 'Paid' || statusStr === 'Cleared') {
        credit = amt;
        runningBal -= amt;
      }
      typeLabel = le.category || 'Payment';
    } else if (type === 'deposit') {
      deposit = amt;
      typeLabel = le.category || 'Deposit';
    } else if (type === 'credit' || type === 'adjustment') {
      if (!statusStr || statusStr === 'Applied') {
        refund = amt;
        runningBal -= amt;
      }
      typeLabel = le.category || 'Credit / Adjustment';
    } else if (type === 'refund') {
      typeLabel = le.category || 'Deposit Refund';
    }

    return {
      date: safeFormatDate(le.entry_date || le.created_at, ''),
      desc: le.description || le.notes || le.category || `Ledger Entry #${le.id}`,
      type: typeLabel,
      debit,
      credit,
      deposit,
      refund,
      runningBalance: Math.max(0, Math.round(runningBal * 100) / 100)
    };
  });

  const totalCharges = Math.round(statementItems.reduce((s, i) => s + i.debit, 0) * 100) / 100;
  const totalPayments = Math.round(statementItems.reduce((s, i) => s + i.credit, 0) * 100) / 100;
  const totalDeposits = Math.round(statementItems.reduce((s, i) => s + i.deposit, 0) * 100) / 100;
  const totalRefunds = Math.round(statementItems.reduce((s, i) => s + i.refund, 0) * 100) / 100;
  const netBalance = Math.max(0, Math.round((totalCharges - totalPayments - totalRefunds) * 100) / 100);

  const firstStmtDate = statementItems[0]?.date;
  const lastStmtDate = statementItems[statementItems.length - 1]?.date;
  const periodLabel = firstStmtDate && lastStmtDate
    ? `${firstStmtDate} – ${lastStmtDate}`
    : 'All Recorded DB Activity';

  // Tolls & Tickets (Tab 7)
  const tollsAndTickets = tollRows.map((t) => {
    const fine = Number(t.amount || 0);
    const adminFee = Number(t.admin_fee || 0);
    const statusStr = String(t.status || '').toLowerCase();
    const displayStatus = statusStr === 'unpaid' || statusStr === 'pending' || statusStr === 'disputed'
      ? `Unpaid / ${t.status}`
      : (t.status ? t.status.charAt(0).toUpperCase() + t.status.slice(1).toLowerCase() : 'Recorded');

    return {
      id: `TCK-${String(t.id).padStart(4, '0')}`,
      date: safeFormatDate(t.violation_date, '—'),
      type: t.violation_type || 'Toll / Citation',
      location: t.location || '—',
      citationNo: t.violation_number || `TCK-${t.id}`,
      fineAmount: fine,
      adminFee,
      totalAmount: Math.round((fine + adminFee) * 100) / 100,
      status: displayStatus,
      notes: t.notes || ''
    };
  });

  const unpaidTollsSum = tollsAndTickets
    .filter((t) => String(t.status).toLowerCase().includes('unpaid'))
    .reduce((sum, t) => sum + t.totalAmount, 0);

  const balanceData = {
    outstandingBalance: Number(driver.balance || 0),
    heldDeposit: totalDeposits > 0 ? totalDeposits : Number(driver.depositHeld || 0),
    unpaidTolls: Math.round(unpaidTollsSum * 100) / 100,
    unpaidCitations: 0,
    lastPaymentDate: payments[0]?.date || '—',
    status: Number(driver.balance || 0) > 0 ? 'Balance Due - Reconciliation Required' : 'Account in Good Standing'
  };

  // Inspections (Tab 5) — match checklist driverName/driverId or linked rental when checklist lacks driver
  const driverNameLower = String(driver.name || '').trim().toLowerCase();
  const validDriverIdTokens = new Set([
    String(driver.id || '').toUpperCase(),
    `DRV-${String(dId).padStart(3, '0')}`,
    String(dId)
  ]);

  const inspections = inspectionRows
    .filter((ins) => {
      const checklist = parseJsonSafe(ins.condition_checklist, {});
      const clName = String(checklist.driverName || '').trim().toLowerCase();
      const clId = String(checklist.driverId || '').trim().toUpperCase();
      if (clName || clId) {
        return (clName && clName === driverNameLower) || (clId && validDriverIdTokens.has(clId));
      }
      return ins.rental_id && rentalIds.includes(Number(ins.rental_id));
    })
    .map((ins) => {
      const checklist = parseJsonSafe(ins.condition_checklist, {});
      const vehicleLabel = ins.vehicle_make && ins.vehicle_model
        ? `${ins.vehicle_make} ${ins.vehicle_model}${ins.vehicle_plate ? ` (${ins.vehicle_plate})` : ''}`
        : (ins.vehicle_id ? `Vehicle #${ins.vehicle_id}` : '—');
      return {
        id: ins.inspection_no || `INSP-${String(ins.id).padStart(4, '0')}`,
        vehicle: vehicleLabel,
        type: ins.inspection_type || 'Fleet Inspection',
        inspectionDate: safeFormatDate(ins.inspection_date, '—'),
        odometer: ins.odometer !== null && ins.odometer !== undefined ? `${Number(ins.odometer).toLocaleString()} mi` : '—',
        inspector: checklist.inspector || 'Unassigned',
        checklistScore: checklist.damageClassification || 'Recorded',
        condition: ins.notes || checklist.existingDamage || 'No notes recorded',
        status: ins.status || 'Completed'
      };
    });

  // Accidents (Tab 6)
  const claimByAccident = new Map(claimRows.filter((c) => c.accident_id).map((c) => [Number(c.accident_id), c]));
  const accidents = accidentRows.map((a) => {
    const linkedClaim = claimByAccident.get(Number(a.id));
    const details = parseJsonSafe(a.details, {});
    const vehicleLabel = a.vehicle_make && a.vehicle_model
      ? `${a.vehicle_make} ${a.vehicle_model}${a.vehicle_plate ? ` (${a.vehicle_plate})` : ''}`
      : (a.vehicle_id ? `Vehicle #${a.vehicle_id}` : '—');
    return {
      id: `ACC-${String(a.id).padStart(3, '0')}`,
      date: safeFormatDate(a.accident_date, '—'),
      vehicle: vehicleLabel,
      location: a.location || '—',
      description: a.description || '—',
      liability: details.driverLiabilityStatus || 'Under Review',
      claimAmount: Number(linkedClaim?.claim_amount || a.estimated_damage || 0),
      insuranceClaimNo: linkedClaim?.claim_number || details.claimNumber || 'N/A',
      claimStatus: linkedClaim?.status || a.status || 'Reported',
      policeReportNo: a.police_report_no || 'N/A'
    };
  });

  // Documents (Tab 9)
  const documents = documentRows.map((doc) => {
    const docType = doc.document_type || 'General';
    const typeLower = docType.toLowerCase();
    const matchedKey = Object.keys(DOC_BADGE_COLORS).find((k) => typeLower.includes(k));
    const badgeColor = matchedKey ? DOC_BADGE_COLORS[matchedKey] : 'bg-slate-100 text-slate-700 border-slate-200';
    const meta = parseJsonSafe(doc.notes, {});
    const expiryStr = safeFormatDate(doc.expiry_date, '');
    const isExpired = expiryStr && new Date(expiryStr) < new Date();
    const isPersonal = typeLower.includes('license') || typeLower.includes('medical') || typeLower.includes('tax') || typeLower.includes('bank') || typeLower.includes('background');

    return {
      id: `DOC-${String(doc.id).padStart(3, '0')}`,
      rawId: Number(doc.id),
      title: doc.title || 'Driver Document',
      name: doc.title || 'Driver Document',
      category: meta.category || docType,
      badgeColor,
      issueDate: safeFormatDate(doc.created_at, '—'),
      expiryDate: expiryStr || 'No Expiry',
      fileSize: doc.file_size ? `${Math.max(1, Math.round(Number(doc.file_size) / 1024))} KB` : (doc.mime_type || 'File'),
      fileType: (doc.mime_type || '').includes('pdf') ? 'pdf' : 'file',
      fileUrl: doc.file_url || '',
      status: isExpired ? 'Expired' : 'Verified',
      isPersonal,
      description: meta.notes || (typeof doc.notes === 'string' && !doc.notes.startsWith('{') ? doc.notes : '') || 'Stored in fleet document repository.'
    };
  });

  return {
    driver,
    rentals,
    payments,
    balanceData,
    inspections,
    accidents,
    tollsAndTickets,
    contracts,
    documents,
    statement: {
      items: statementItems,
      totalCharges,
      totalPayments,
      totalDeposits: totalDeposits > 0 ? totalDeposits : Number(driver.depositHeld || 0),
      totalRefunds,
      netBalance,
      periodLabel
    }
  };
}

module.exports = {
  getAllDrivers,
  getDriverById,
  getDriverDetails,
  createDriver,
  updateDriver,
  deleteDriver
};
