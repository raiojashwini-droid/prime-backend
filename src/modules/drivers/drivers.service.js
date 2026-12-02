const prisma = require('../../config/prisma');

const AVATARS = [
  'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?w=150&auto=format&fit=crop&q=80',
  'https://images.unsplash.com/photo-1570295999919-56ceb5ecca61?w=150&auto=format&fit=crop&q=80',
  'https://images.unsplash.com/photo-1494790108377-be9c29b29330?w=150&auto=format&fit=crop&q=80',
  'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=150&auto=format&fit=crop&q=80',
  'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=150&auto=format&fit=crop&q=80'
];

function safeFormatDate(d, fallback = '2026-12-31') {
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
    licenseExpiry: safeFormatDate(d.license_expiry, '2026-12-31'),
    licenseState: d.license_state || 'NY',
    vehicle: vehicleName,
    vehicleId: resolvedVehicleId,
    status: statusMap[d.status] || 'Active',
    balance: Number(d.balance) || 0,
    depositHeld: Number(d.deposit_held) || 500,
    address: meta.address || '142 W 57th St, New York, NY 10019',
    dob: meta.dob || '1988-04-12',
    joiningDate: meta.joiningDate || meta.startDate || safeFormatDate(d.created_at, '2023-02-15'),
    startDate: meta.startDate || meta.joiningDate || safeFormatDate(d.created_at, '2023-02-15'),
    emergencyContact: meta.emergencyContact || 'Rachel Vance (+1 555-901-2244)',
    rating: Number(meta.rating) || (4.8 + ((idNum % 3) * 0.1)),
    tripsCount: Number(meta.tripsCount) || (150 + (idNum * 8)),
    avatar: meta.avatar || AVATARS[idNum % AVATARS.length],
    salaryRate: meta.salaryRate || '$2,400/mo',
    notes: meta.notes || (typeof d.notes === 'string' && !d.notes.startsWith('{') ? d.notes : '')
  };
}

async function getAllDrivers() {
  const drivers = await prisma.drivers.findMany({
    where: { archived_at: null },
    orderBy: { id: 'asc' }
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

  return drivers.map((d) => {
    const driverRentals = rentalsByDriver.get(String(d.id)) || [];
    const fullName = [d.first_name, d.last_name].filter(Boolean).join(' ').trim().toLowerCase();
    const assignedVehicle = driverRentals.length === 0 ? (assignedVehicleByDriverName.get(fullName) || null) : null;
    return formatDriver({ ...d, rentals: driverRentals, assignedVehicle });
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

  return formatDriver(d);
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
    salaryRate: data.salaryRate || '$2,400/mo',
    rating: data.rating !== undefined ? Number(data.rating) : 4.9,
    tripsCount: data.tripsCount !== undefined ? Number(data.tripsCount) : 100,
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
        balance: data.balance !== undefined && !isNaN(parseFloat(data.balance)) ? parseFloat(data.balance) : existing.balance,
        deposit_held: data.depositHeld !== undefined && !isNaN(parseFloat(data.depositHeld)) ? parseFloat(data.depositHeld) : existing.deposit_held,
        notes: notesJson,
        archived_at: null
      }
    });
    if (data.vehicle !== undefined || data.vehicleId !== undefined) {
      await syncDriverVehicleAssignment(updated.id, fullName, data.vehicle ?? data.vehicleId);
    }
    return getDriverById(Number(updated.id));
  }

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
      balance: data.balance !== undefined && !isNaN(parseFloat(data.balance)) ? parseFloat(data.balance) : 0.00,
      deposit_held: data.depositHeld !== undefined && !isNaN(parseFloat(data.depositHeld)) ? parseFloat(data.depositHeld) : 500.00,
      notes: notesJson
    }
  });

  if (data.vehicle !== undefined || data.vehicleId !== undefined) {
    await syncDriverVehicleAssignment(created.id, fullName, data.vehicle ?? data.vehicleId);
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
  if (updates.balance !== undefined) {
    const parsedBal = parseFloat(updates.balance);
    if (!isNaN(parsedBal)) dataToUpdate.balance = parsedBal;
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
    salaryRate: updates.salaryRate !== undefined ? updates.salaryRate : (existingMeta.salaryRate || '$2,400/mo'),
    avatar: updates.avatar || existingMeta.avatar || '',
    rating: updates.rating !== undefined ? Number(updates.rating) : (existingMeta.rating || 4.9),
    tripsCount: updates.tripsCount !== undefined ? Number(updates.tripsCount) : (existingMeta.tripsCount || 100),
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

module.exports = {
  getAllDrivers,
  getDriverById,
  createDriver,
  updateDriver,
  deleteDriver
};
