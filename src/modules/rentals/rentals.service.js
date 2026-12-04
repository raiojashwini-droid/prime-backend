const prisma = require('../../config/prisma');

function safeFormatDate(d, fallback = '2026-11-17') {
  if (!d) return fallback;
  if (typeof d === 'string') return d.split('T')[0];
  if (d instanceof Date && !isNaN(d.getTime())) return d.toISOString().split('T')[0];
  try {
    const parsed = new Date(d);
    if (!isNaN(parsed.getTime())) return parsed.toISOString().split('T')[0];
  } catch (err) {}
  return fallback;
}

function parseTermsMeta(terms) {
  if (!terms) return {};
  if (typeof terms === 'object') return { ...terms };
  try {
    return JSON.parse(terms);
  } catch (e) {
    return { notes: String(terms) };
  }
}

function stripLargeImagesFromAgreementData(agreementData) {
  if (!agreementData || typeof agreementData !== 'object') return null;
  const { driverSignature, representativeSignature, ...rest } = agreementData;
  return rest;
}

function buildTermsMeta(data = {}, existingMeta = {}) {
  const sanitizedAgreementData = data.agreementData
    ? stripLargeImagesFromAgreementData(data.agreementData)
    : existingMeta.agreementData || null;

  return {
    ...existingMeta,
    rentalType: data.rentalType || existingMeta.rentalType || 'Commercial Weekly',
    pickupLocation: data.pickupLocation || existingMeta.pickupLocation || 'JFK Airport Fleet Hub',
    dropoffLocation: data.dropoffLocation || existingMeta.dropoffLocation || 'Manhattan Financial Center',
    paymentMethod: data.paymentMethod || existingMeta.paymentMethod || 'Corporate ACH',
    paymentSchedule: data.paymentSchedule || data.paymentDueDay || existingMeta.paymentSchedule || 'Every Monday',
    paymentDueDay: data.paymentDueDay || data.paymentSchedule || existingMeta.paymentDueDay || 'Every Monday',
    mileageAllowance: data.mileageAllowance !== undefined ? Number(data.mileageAllowance) : (existingMeta.mileageAllowance || 0),
    excessMileageRate: data.excessMileageRate !== undefined ? Number(data.excessMileageRate) : (existingMeta.excessMileageRate || 0.25),
    approvedTerms: data.approvedTerms || existingMeta.approvedTerms || [],
    discount: data.discount !== undefined ? Number(data.discount) : (existingMeta.discount ?? 0),
    paymentStatus: data.paymentStatus || existingMeta.paymentStatus || null,
    notes: data.notes !== undefined ? data.notes : (existingMeta.notes || ''),

    // Handover / pickup metadata
    pickupDateTime: data.pickupDateTime || existingMeta.pickupDateTime || null,
    pickupFuelLevel: data.pickupFuelLevel || existingMeta.pickupFuelLevel || 'Full (100%)',
    pickupCondition: data.pickupCondition || existingMeta.pickupCondition || 'Pristine / No visible damage',
    pickupRemarks: data.pickupRemarks || existingMeta.pickupRemarks || null,
    existingDamage: data.existingDamage || existingMeta.existingDamage || null,

    // Agreement snapshot metadata (signature binary/data stays in rental_signatures)
    agreementId: data.agreementId || existingMeta.agreementId || null,
    agreementStatus: data.agreementStatus || existingMeta.agreementStatus || null,
    signedAt: data.signedAt || existingMeta.signedAt || null,
    agreementData: sanitizedAgreementData,

    // Return / settlement audit metadata
    returnDateTime: data.returnDateTime !== undefined ? data.returnDateTime : (existingMeta.returnDateTime ?? null),
    returnOdometer: data.returnOdometer !== undefined ? Number(data.returnOdometer) : (existingMeta.returnOdometer ?? null),
    returnFuelLevel: data.returnFuelLevel !== undefined ? data.returnFuelLevel : (existingMeta.returnFuelLevel ?? null),
    returnCondition: data.returnCondition !== undefined ? data.returnCondition : (existingMeta.returnCondition ?? null),
    returnRemarks: data.returnRemarks !== undefined ? data.returnRemarks : (existingMeta.returnRemarks ?? null),
    returnStatus: data.returnStatus !== undefined ? data.returnStatus : (existingMeta.returnStatus ?? null),
    hasDamage: data.hasDamage !== undefined ? Boolean(data.hasDamage) : Boolean(existingMeta.hasDamage),
    damageNotes: data.damageNotes !== undefined ? data.damageNotes : (existingMeta.damageNotes || ''),
    damageFee: data.damageFee !== undefined ? Number(data.damageFee) : (existingMeta.damageFee ?? 0),
    distanceTravelled: data.distanceTravelled !== undefined ? Number(data.distanceTravelled) : (existingMeta.distanceTravelled ?? null),
    settlementSummary: data.settlementSummary !== undefined ? data.settlementSummary : (existingMeta.settlementSummary ?? null),

    // Amendment history log
    amendmentHistory: Array.isArray(data.amendmentHistory)
      ? data.amendmentHistory
      : (Array.isArray(existingMeta.amendmentHistory) ? existingMeta.amendmentHistory : [])
  };
}

function formatRental(r) {
  const v = r.vehicles;
  const d = r.drivers;
  const signatures = Array.isArray(r.rental_signatures) ? r.rental_signatures : [];
  const dbAmendments = Array.isArray(r.rental_amendments) ? r.rental_amendments : [];

  const vehicleName = v ? `${v.make} ${v.model} (${v.plate})` : 'Vehicle N/A';
  const driverName = d ? ([d.first_name, d.last_name].filter(Boolean).join(' ').trim() || 'Driver N/A') : 'Driver N/A';

  const weeklyRent = (r.weekly_rate !== null && r.weekly_rate !== undefined) ? Number(r.weekly_rate) : 450.00;
  const deposit = (r.deposit_amount !== null && r.deposit_amount !== undefined) ? Number(r.deposit_amount) : 500.00;

  const startStr = safeFormatDate(r.start_date, '2026-11-17');
  const endStr = safeFormatDate(r.end_date, '2026-12-01');

  const meta = parseTermsMeta(r.terms);

  const startDateObj = new Date(startStr);
  const endDateObj = new Date(endStr);
  const diffDays = (!isNaN(startDateObj.getTime()) && !isNaN(endDateObj.getTime()))
    ? Math.max(1, Math.round((endDateObj - startDateObj) / (24 * 60 * 60 * 1000)))
    : 7;
  const weeks = Math.max(1, Math.ceil(diffDays / 7));
  const amount = Math.round(weeklyRent * weeks);
  const tax = Math.round(amount * 0.08);
  const discount = Number(meta.discount ?? 0);
  const total = Math.max(0, amount + tax - discount);

  const reverseStatusMap = {
    draft: 'Draft',
    awaiting_signature: 'Awaiting Signature',
    active: 'Active',
    renewed: 'Renewed',
    terminated: 'Terminated',
    completed: 'Completed'
  };

  const statusStr = reverseStatusMap[r.status] || 'Draft';
  const derivedAgreementStatus = r.status === 'awaiting_signature'
    ? 'Awaiting Signature'
    : r.status === 'draft'
      ? 'Draft'
      : 'Signed';
  const agreementStatusStr = meta.agreementStatus || derivedAgreementStatus;

  const rawContract = r.contract_no ? String(r.contract_no) : `RNT-${String(r.id || 1001)}`;
  const agreementDigits = rawContract.replace(/[^0-9]/g, '').slice(-4) || '1001';

  const driverSigRow = signatures.find((s) => s.signer_role === 'driver');
  const repSigRow = signatures.find((s) => s.signer_role === 'owner' || s.signer_role === 'manager');

  const hydratedDriverSig = driverSigRow?.signature_data || (agreementStatusStr === 'Signed' ? driverName : null);
  const hydratedRepSig = repSigRow?.signature_data || (agreementStatusStr === 'Signed' ? 'Authorized Officer' : null);
  const hydratedSignedAt = driverSigRow?.signed_at
    ? new Date(driverSigRow.signed_at).toISOString()
    : (meta.signedAt || (agreementStatusStr === 'Signed' ? `${startStr}T09:15:00` : null));

  const fallbackDbAmendments = dbAmendments.map((a) => ({
    id: `AMD-${a.id}`,
    amendedAt: a.created_at ? new Date(a.created_at).toISOString() : new Date().toISOString(),
    amendedBy: 'Authorized Officer',
    reason: a.reason || a.amendment_type || 'Contract amendment',
    changes: [
      ...(a.previous_end_date && a.new_end_date && safeFormatDate(a.previous_end_date) !== safeFormatDate(a.new_end_date)
        ? [{ field: 'Contract End Date', oldVal: safeFormatDate(a.previous_end_date), newVal: safeFormatDate(a.new_end_date) }]
        : []),
      ...(a.previous_weekly_rate !== null && a.new_weekly_rate !== null && Number(a.previous_weekly_rate) !== Number(a.new_weekly_rate)
        ? [{ field: 'Weekly Rate', oldVal: `$${Number(a.previous_weekly_rate)}`, newVal: `$${Number(a.new_weekly_rate)}` }]
        : [])
    ]
  }));

  const amendmentHistory = (Array.isArray(meta.amendmentHistory) && meta.amendmentHistory.length > 0)
    ? meta.amendmentHistory
    : fallbackDbAmendments;

  const baseAgreementData = {
    owner: 'PrimeRoute Fleet Operations',
    renter: driverName,
    license: d?.license_number || 'DL-PENDING',
    vehicle: vehicleName,
    vin: v?.vin || 'VIN-PENDING',
    plate: v?.plate || 'PLATE-PENDING',
    weeklyRent,
    securityDeposit: deposit,
    paymentDueDay: meta.paymentSchedule || meta.paymentDueDay || 'Every Monday'
  };

  return {
    id: rawContract,
    dbId: Number(r.id),
    customer: driverName,
    customerPhone: d?.phone || '',
    customerEmail: d?.email || '',
    vehicle: vehicleName,
    vehicleId: v ? `VEH-${String(v.id).padStart(3, '0')}` : null,
    driver: driverName,
    driverId: d ? `DRV-${String(Number(d.id) + 100).padStart(3, '0')}` : null,
    startDate: startStr,
    endDate: endStr,
    rentalType: meta.rentalType || 'Commercial Weekly',
    pickupLocation: meta.pickupLocation || 'JFK Airport Fleet Hub',
    dropoffLocation: meta.dropoffLocation || 'Manhattan Financial Center',
    amount,
    deposit,
    tax,
    discount,
    total,
    paymentStatus: meta.paymentStatus || (['active', 'renewed', 'completed'].includes(r.status) ? 'Paid' : 'Pending'),
    status: statusStr,
    paymentMethod: meta.paymentMethod || 'Corporate ACH',
    notes: meta.notes || (typeof r.terms === 'string' && !r.terms.startsWith('{') ? r.terms : 'Commercial fleet lease agreement.'),
    pickupDateTime: meta.pickupDateTime || `${startStr}T09:00:00`,
    pickupOdometer: (r.mileage_at_pickup !== null && r.mileage_at_pickup !== undefined) ? Number(r.mileage_at_pickup) : 24500,
    pickupFuelLevel: meta.pickupFuelLevel || 'Full (100%)',
    pickupCondition: meta.pickupCondition || 'Pristine / No visible damage',
    pickupRemarks: meta.pickupRemarks || `Handover inspection verified with ${driverName}.`,
    existingDamage: meta.existingDamage || 'None documented',
    weeklyRent,
    paymentDueDay: meta.paymentSchedule || meta.paymentDueDay || 'Every Monday',
    securityDeposit: deposit,
    mileageAllowance: meta.mileageAllowance || 0,
    excessMileageRate: meta.excessMileageRate || 0.25,
    approvedTerms: meta.approvedTerms || [],
    agreementStatus: agreementStatusStr,
    agreementData: {
      ...baseAgreementData,
      ...(meta.agreementData || {})
    },
    driverSignature: hydratedDriverSig,
    representativeSignature: hydratedRepSig,
    signedAt: hydratedSignedAt,
    agreementId: meta.agreementId || `AGR-${agreementDigits}`,
    returnDateTime: meta.returnDateTime || null,
    returnOdometer: (r.mileage_at_return !== null && r.mileage_at_return !== undefined)
      ? Number(r.mileage_at_return)
      : (meta.returnOdometer ?? null),
    returnFuelLevel: meta.returnFuelLevel || null,
    returnCondition: meta.returnCondition || null,
    returnRemarks: meta.returnRemarks || null,
    returnStatus: meta.returnStatus || (r.status === 'completed' ? 'Returned & Settled' : 'Pending Return'),
    hasDamage: Boolean(meta.hasDamage),
    damageNotes: meta.damageNotes || '',
    damageFee: meta.damageFee !== undefined ? Number(meta.damageFee) : 0,
    distanceTravelled: meta.distanceTravelled !== undefined && meta.distanceTravelled !== null ? Number(meta.distanceTravelled) : null,
    settlementSummary: meta.settlementSummary || null,
    amendmentHistory
  };
}

async function syncSignaturesForRental(rentalId, data, driverName, repName) {
  if (!rentalId) return;
  const signedAt = data.signedAt ? new Date(data.signedAt) : new Date();
  const entries = [
    { role: 'driver', sig: data.driverSignature, signerName: driverName || 'Driver' },
    { role: 'owner', sig: data.representativeSignature, signerName: repName || 'PrimeRoute Representative' }
  ];

  for (const entry of entries) {
    if (!entry.sig || typeof entry.sig !== 'string') continue;
    const existingSig = await prisma.rental_signatures.findFirst({
      where: { rental_id: rentalId, signer_role: entry.role }
    }).catch(() => null);

    if (existingSig) {
      await prisma.rental_signatures.update({
        where: { id: existingSig.id },
        data: {
          signer_name: entry.signerName,
          signature_data: entry.sig,
          signed_at: signedAt,
          updated_at: new Date()
        }
      }).catch(() => {});
    } else {
      await prisma.rental_signatures.create({
        data: {
          rental_id: rentalId,
          signer_name: entry.signerName,
          signer_role: entry.role,
          signature_data: entry.sig,
          signed_at: signedAt
        }
      }).catch(() => {});
    }
  }
}

async function recordAmendmentIfPresent(existing, updates, existingMeta) {
  const nextList = Array.isArray(updates.amendmentHistory) ? updates.amendmentHistory : null;
  if (!nextList || nextList.length === 0) return;

  const prevList = Array.isArray(existingMeta.amendmentHistory) ? existingMeta.amendmentHistory : [];
  const prevIds = new Set(prevList.map((a) => a.id));
  const latest = nextList.find((a) => !prevIds.has(a.id));
  if (!latest) return;

  await prisma.rental_amendments.create({
    data: {
      rental_id: existing.id,
      amendment_type: 'Extension & Terms Amendment',
      previous_end_date: existing.end_date || null,
      new_end_date: updates.endDate ? new Date(updates.endDate) : existing.end_date || null,
      previous_weekly_rate: existing.weekly_rate !== undefined ? existing.weekly_rate : null,
      new_weekly_rate: updates.weeklyRent !== undefined && updates.weeklyRent !== ''
        ? parseFloat(updates.weeklyRent)
        : existing.weekly_rate,
      reason: latest.reason || 'Contract terms amended'
    }
  }).catch(() => {});
}

async function getAllRentals() {
  // Fetch separately and join in-memory to avoid Prisma crashes if a rental references a deleted driver/vehicle
  const [rentals, drivers, vehicles, signatures, amendments] = await Promise.all([
    prisma.rentals.findMany({ orderBy: { id: 'asc' } }),
    prisma.drivers.findMany().catch(() => []),
    prisma.vehicles.findMany().catch(() => []),
    prisma.rental_signatures.findMany().catch(() => []),
    prisma.rental_amendments.findMany({ orderBy: { id: 'desc' } }).catch(() => [])
  ]);

  const driverMap = new Map(drivers.map((d) => [String(d.id), d]));
  const vehicleMap = new Map(vehicles.map((v) => [String(v.id), v]));

  const sigMap = new Map();
  for (const sig of signatures) {
    const key = String(sig.rental_id);
    if (!sigMap.has(key)) sigMap.set(key, []);
    sigMap.get(key).push(sig);
  }

  const amendMap = new Map();
  for (const amend of amendments) {
    const key = String(amend.rental_id);
    if (!amendMap.has(key)) amendMap.set(key, []);
    amendMap.get(key).push(amend);
  }

  return rentals.map((r) => {
    const v = vehicleMap.get(String(r.vehicle_id)) || null;
    const d = driverMap.get(String(r.driver_id)) || null;
    const key = String(r.id);
    return formatRental({
      ...r,
      vehicles: v,
      drivers: d,
      rental_signatures: sigMap.get(key) || [],
      rental_amendments: amendMap.get(key) || []
    });
  });
}

async function findRentalEntity(id) {
  if (!id) return null;
  const strId = String(id).trim();

  let rental = null;

  // 1. Exact contract_no match
  rental = await prisma.rentals.findFirst({
    where: { contract_no: strId }
  }).catch(() => null);

  // 2. Numeric primary key match
  if (!rental && !isNaN(Number(strId))) {
    rental = await prisma.rentals.findFirst({
      where: { id: BigInt(strId) }
    }).catch(() => null);
  }

  // 3. Fallback partial match
  if (!rental) {
    rental = await prisma.rentals.findFirst({
      where: { contract_no: { contains: strId } }
    }).catch(() => null);
  }

  if (!rental) return null;

  // Safely attach vehicle, driver, signatures, and amendments without relational join crashes
  const [v, d, signatures, amendments] = await Promise.all([
    rental.vehicle_id
      ? prisma.vehicles.findFirst({ where: { id: rental.vehicle_id } }).catch(() => null)
      : Promise.resolve(null),
    rental.driver_id
      ? prisma.drivers.findFirst({ where: { id: rental.driver_id } }).catch(() => null)
      : Promise.resolve(null),
    prisma.rental_signatures.findMany({ where: { rental_id: rental.id } }).catch(() => []),
    prisma.rental_amendments.findMany({ where: { rental_id: rental.id }, orderBy: { id: 'desc' } }).catch(() => [])
  ]);

  return {
    ...rental,
    vehicles: v,
    drivers: d,
    rental_signatures: signatures,
    rental_amendments: amendments
  };
}

async function getRentalById(id) {
  const r = await findRentalEntity(id);

  if (!r) {
    const err = new Error('Rental contract not found');
    err.status = 404;
    throw err;
  }

  return formatRental(r);
}

async function createRental(data) {
  // 1. Resolve vehicle entity
  let vehicleEntity = null;
  if (data.vehicleId) {
    const vStr = String(data.vehicleId).replace(/^VEH-0*/i, '').trim();
    if (!isNaN(Number(vStr))) {
      vehicleEntity = await prisma.vehicles.findFirst({ where: { id: BigInt(vStr) } });
    }
  }
  if (!vehicleEntity && data.vehicle) {
    const plateMatch = data.vehicle.match(/\(([^)]+)\)/);
    const plate = plateMatch ? plateMatch[1].trim() : data.vehicle.trim();
    vehicleEntity = await prisma.vehicles.findFirst({
      where: {
        OR: [
          { plate: plate },
          { plate: data.vehicle }
        ]
      }
    });
  }
  if (!vehicleEntity) {
    vehicleEntity = (await prisma.vehicles.findFirst({ where: { status: 'available' } })) || (await prisma.vehicles.findFirst());
  }

  if (!vehicleEntity) {
    const err = new Error('No eligible vehicle found in fleet to assign.');
    err.status = 400;
    throw err;
  }

  // 2. Resolve driver entity
  let driverEntity = null;
  if (data.driverId) {
    const dStr = String(data.driverId).trim();
    if (dStr.toUpperCase().startsWith('DRV-')) {
      const numPart = parseInt(dStr.toUpperCase().replace('DRV-', ''), 10);
      if (!isNaN(numPart)) {
        if (numPart > 100) {
          driverEntity = await prisma.drivers.findFirst({ where: { id: BigInt(numPart - 100) } });
        }
        if (!driverEntity) {
          driverEntity = await prisma.drivers.findFirst({ where: { id: BigInt(numPart) } });
        }
      }
    } else if (!isNaN(Number(dStr))) {
      driverEntity = await prisma.drivers.findFirst({ where: { id: BigInt(dStr) } });
    }
  }
  if (!driverEntity && (data.driver || data.customer)) {
    const targetName = (data.driver || data.customer).trim();
    const names = targetName.split(' ');
    driverEntity = await prisma.drivers.findFirst({
      where: {
        OR: [
          { first_name: names[0] },
          { email: targetName }
        ]
      }
    });
  }
  if (!driverEntity) {
    driverEntity = (await prisma.drivers.findFirst({ where: { archived_at: null } })) || (await prisma.drivers.findFirst());
  }

  if (!driverEntity) {
    const err = new Error('No active driver found in registry to assign.');
    err.status = 400;
    throw err;
  }

  const contractNo = data.id || '';

  const RENTAL_STATUS_MAP = {
    'Draft': 'draft',
    'Awaiting Signature': 'awaiting_signature',
    'Active': 'active',
    'Renewed': 'renewed',
    'Terminated': 'terminated',
    'Completed': 'completed',
    draft: 'draft',
    awaiting_signature: 'awaiting_signature',
    active: 'active',
    renewed: 'renewed',
    terminated: 'terminated',
    completed: 'completed'
  };

  const statusVal = RENTAL_STATUS_MAP[data.status] || RENTAL_STATUS_MAP[data.agreementStatus] || 'draft';

  const existingContract = contractNo
    ? await prisma.rentals.findFirst({ where: { contract_no: contractNo } })
    : null;
  const existingMeta = existingContract ? parseTermsMeta(existingContract.terms) : {};
  const metaData = buildTermsMeta(data, existingMeta);
  const termsJson = JSON.stringify(metaData);

  const driverFullName = `${driverEntity.first_name} ${driverEntity.last_name}`.trim();
  const repFullName = data.agreementData?.representativeName || 'Authorized Officer';

  if (existingContract) {
    const updated = await prisma.rentals.update({
      where: { id: existingContract.id },
      data: {
        vehicle_id: vehicleEntity.id,
        driver_id: driverEntity.id,
        status: statusVal,
        start_date: data.startDate ? new Date(data.startDate) : existingContract.start_date,
        end_date: data.endDate ? new Date(data.endDate) : existingContract.end_date,
        weekly_rate: data.weeklyRent !== undefined && data.weeklyRent !== '' ? parseFloat(data.weeklyRent) : existingContract.weekly_rate,
        deposit_amount: (data.deposit !== undefined && data.deposit !== '')
          ? parseFloat(data.deposit)
          : (data.securityDeposit !== undefined && data.securityDeposit !== '')
          ? parseFloat(data.securityDeposit)
          : existingContract.deposit_amount,
        ...(data.pickupOdometer !== undefined && data.pickupOdometer !== ''
          ? { mileage_at_pickup: parseInt(data.pickupOdometer, 10) || 0 }
          : {}),
        ...(data.returnOdometer !== undefined && data.returnOdometer !== null && data.returnOdometer !== ''
          ? { mileage_at_return: parseInt(data.returnOdometer, 10) }
          : {}),
        terms: termsJson
      }
    });

    await syncSignaturesForRental(updated.id, data, driverFullName, repFullName);
    await syncVehicleOnRentalChange({
      oldVehicleId: existingContract.vehicle_id,
      newVehicleId: vehicleEntity.id,
      status: statusVal,
      updates: data
    });

    return getRentalById(Number(updated.id));
  }

  const created = await prisma.rentals.create({
    data: {
      contract_no: contractNo || `PENDING-${Date.now()}`,
      vehicle_id: vehicleEntity.id,
      driver_id: driverEntity.id,
      created_by: BigInt(1),
      status: statusVal,
      start_date: data.startDate ? new Date(data.startDate) : new Date(),
      end_date: data.endDate ? new Date(data.endDate) : new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
      weekly_rate: data.weeklyRent !== undefined && data.weeklyRent !== '' ? parseFloat(data.weeklyRent) : 450.00,
      deposit_amount: (data.deposit !== undefined && data.deposit !== '')
        ? parseFloat(data.deposit)
        : (data.securityDeposit !== undefined && data.securityDeposit !== '')
        ? parseFloat(data.securityDeposit)
        : 500.00,
      mileage_at_pickup: data.pickupOdometer ? parseInt(data.pickupOdometer, 10) : 0,
      mileage_at_return: (data.returnOdometer !== undefined && data.returnOdometer !== null && data.returnOdometer !== '')
        ? parseInt(data.returnOdometer, 10)
        : null,
      terms: termsJson
    }
  });

  if (!contractNo) {
    await prisma.rentals.update({
      where: { id: created.id },
      data: { contract_no: `PR-CTR-${new Date().getFullYear()}-${String(created.id).padStart(4, '0')}` }
    });
  }

  await syncSignaturesForRental(created.id, data, driverFullName, repFullName);
  await syncVehicleOnRentalChange({
    oldVehicleId: vehicleEntity.id,
    newVehicleId: vehicleEntity.id,
    status: statusVal,
    updates: data
  });

  return getRentalById(Number(created.id));
}

async function syncVehicleOnRentalChange({ oldVehicleId, newVehicleId, status, updates = {} }) {
  const targetVehicleId = newVehicleId || oldVehicleId;
  if (!targetVehicleId) return;

  if (oldVehicleId && newVehicleId && String(newVehicleId) !== String(oldVehicleId)) {
    await prisma.vehicles.update({
      where: { id: oldVehicleId },
      data: { status: 'available' }
    }).catch(() => {});
  }

  const returnOdoNum = updates.returnOdometer !== undefined && updates.returnOdometer !== null && updates.returnOdometer !== ''
    ? parseInt(updates.returnOdometer, 10)
    : null;

  if (status === 'completed' || status === 'terminated') {
    const returnStatus = (updates.hasDamage || updates.vehicleStatusOnReturn === 'Maintenance')
      ? 'maintenance'
      : 'available';
    await prisma.vehicles.update({
      where: { id: targetVehicleId },
      data: {
        status: returnStatus,
        ...(returnOdoNum !== null && !isNaN(returnOdoNum) ? { mileage: returnOdoNum } : {})
      }
    }).catch(() => {});
  } else if (status === 'active' || status === 'renewed') {
    await prisma.vehicles.update({
      where: { id: targetVehicleId },
      data: { status: 'rented' }
    }).catch(() => {});
  }
}

async function updateRental(id, updates) {
  const existing = await findRentalEntity(id);
  if (!existing) {
    const err = new Error('Rental contract not found');
    err.status = 404;
    throw err;
  }

  const dataToUpdate = {};
  const statusMap = {
    'Draft': 'draft',
    'Awaiting Signature': 'awaiting_signature',
    'Active': 'active',
    'Renewed': 'renewed',
    'Terminated': 'terminated',
    'Completed': 'completed',
    draft: 'draft',
    awaiting_signature: 'awaiting_signature',
    active: 'active',
    renewed: 'renewed',
    terminated: 'terminated',
    completed: 'completed'
  };

  if (updates.status && statusMap[updates.status]) {
    dataToUpdate.status = statusMap[updates.status];
  } else if (updates.agreementStatus && statusMap[updates.agreementStatus]) {
    dataToUpdate.status = statusMap[updates.agreementStatus];
  }

  if (updates.startDate) dataToUpdate.start_date = new Date(updates.startDate);
  if (updates.endDate) dataToUpdate.end_date = new Date(updates.endDate);
  if (updates.weeklyRent !== undefined && updates.weeklyRent !== '') {
    dataToUpdate.weekly_rate = parseFloat(updates.weeklyRent);
  } else if (updates.weekly_rate !== undefined && updates.weekly_rate !== '') {
    dataToUpdate.weekly_rate = parseFloat(updates.weekly_rate);
  }
  if (updates.deposit !== undefined && updates.deposit !== '') {
    dataToUpdate.deposit_amount = parseFloat(updates.deposit);
  } else if (updates.securityDeposit !== undefined && updates.securityDeposit !== '') {
    dataToUpdate.deposit_amount = parseFloat(updates.securityDeposit);
  }
  if (updates.pickupOdometer !== undefined && updates.pickupOdometer !== null && updates.pickupOdometer !== '') {
    const pOdo = parseInt(updates.pickupOdometer, 10);
    if (!isNaN(pOdo)) dataToUpdate.mileage_at_pickup = pOdo;
  }
  if (updates.returnOdometer !== undefined && updates.returnOdometer !== null && updates.returnOdometer !== '') {
    const rOdo = parseInt(updates.returnOdometer, 10);
    if (!isNaN(rOdo)) dataToUpdate.mileage_at_return = rOdo;
  }

  const existingMeta = parseTermsMeta(existing.terms);
  const mergedMeta = buildTermsMeta(updates, existingMeta);
  dataToUpdate.terms = JSON.stringify(mergedMeta);

  if (updates.vehicleId) {
    const vStr = String(updates.vehicleId).replace(/^VEH-0*/i, '').trim();
    if (!isNaN(Number(vStr))) {
      const vFound = await prisma.vehicles.findFirst({ where: { id: BigInt(vStr) } });
      if (vFound) dataToUpdate.vehicle_id = vFound.id;
    }
  } else if (updates.vehicle) {
    const plateMatch = updates.vehicle.match(/\(([^)]+)\)/);
    const plate = plateMatch ? plateMatch[1].trim() : updates.vehicle.trim();
    const vFound = await prisma.vehicles.findFirst({ where: { plate: plate } });
    if (vFound) dataToUpdate.vehicle_id = vFound.id;
  }

  if (updates.driverId) {
    const dStr = String(updates.driverId).trim();
    if (dStr.toUpperCase().startsWith('DRV-')) {
      const numPart = parseInt(dStr.toUpperCase().replace('DRV-', ''), 10);
      if (!isNaN(numPart)) {
        let dFound = null;
        if (numPart > 100) {
          dFound = await prisma.drivers.findFirst({ where: { id: BigInt(numPart - 100) } });
        }
        if (!dFound) {
          dFound = await prisma.drivers.findFirst({ where: { id: BigInt(numPart) } });
        }
        if (dFound) dataToUpdate.driver_id = dFound.id;
      }
    } else if (!isNaN(Number(dStr))) {
      const dFound = await prisma.drivers.findFirst({ where: { id: BigInt(dStr) } });
      if (dFound) dataToUpdate.driver_id = dFound.id;
    }
  } else if (updates.driver || updates.customer) {
    const targetName = (updates.driver || updates.customer).trim();
    const names = targetName.split(' ');
    const dFound = await prisma.drivers.findFirst({
      where: {
        OR: [
          { first_name: names[0] },
          { email: targetName }
        ]
      }
    });
    if (dFound) dataToUpdate.driver_id = dFound.id;
  }

  await recordAmendmentIfPresent(existing, updates, existingMeta);

  const updated = await prisma.rentals.update({
    where: { id: existing.id },
    data: dataToUpdate
  });

  const driverName = existing.drivers
    ? `${existing.drivers.first_name} ${existing.drivers.last_name}`.trim()
    : (updates.driver || updates.customer || 'Driver');
  const repName = updates.agreementData?.representativeName || 'Authorized Officer';
  await syncSignaturesForRental(updated.id, updates, driverName, repName);

  await syncVehicleOnRentalChange({
    oldVehicleId: existing.vehicle_id,
    newVehicleId: dataToUpdate.vehicle_id || existing.vehicle_id,
    status: dataToUpdate.status || existing.status,
    updates
  });

  return getRentalById(Number(updated.id));
}

async function deleteRental(id) {
  const rental = await findRentalEntity(id);
  if (rental) {
    try {
      await prisma.rental_signatures.deleteMany({ where: { rental_id: rental.id } }).catch(() => {});
      await prisma.rental_amendments.deleteMany({ where: { rental_id: rental.id } }).catch(() => {});
      await prisma.expenses.deleteMany({ where: { rental_id: rental.id } }).catch(() => {});
      await prisma.inspections.deleteMany({ where: { rental_id: rental.id } }).catch(() => {});
      await prisma.invoices.deleteMany({ where: { rental_id: rental.id } }).catch(() => {});
      await prisma.accidents.deleteMany({ where: { rental_id: rental.id } }).catch(() => {});
      await prisma.ledger_entries.deleteMany({ where: { rental_id: rental.id } }).catch(() => {});
      await prisma.tolls_tickets.deleteMany({ where: { rental_id: rental.id } }).catch(() => {});
      await prisma.documents.deleteMany({ where: { rental_id: rental.id } }).catch(() => {});

      if (rental.vehicle_id) {
        await prisma.vehicles.update({
          where: { id: rental.vehicle_id },
          data: { status: 'available' }
        }).catch(() => {});
      }

      await prisma.rentals.delete({
        where: { id: rental.id }
      });
      return { success: true, message: 'Rental contract permanently removed from database' };
    } catch (err) {
      console.warn('Cascade delete encountered error, using raw delete:', err?.message);
      try {
        await prisma.$executeRawUnsafe('SET FOREIGN_KEY_CHECKS = 0');
        await prisma.$executeRawUnsafe(`DELETE FROM rentals WHERE id = ${rental.id}`);
        await prisma.$executeRawUnsafe('SET FOREIGN_KEY_CHECKS = 1');
        if (rental.vehicle_id) {
          await prisma.vehicles.update({
            where: { id: rental.vehicle_id },
            data: { status: 'available' }
          }).catch(() => {});
        }
        return { success: true, message: 'Rental contract permanently removed from database' };
      } catch (rawErr) {
        console.error('Raw deleteRental error:', rawErr);
        throw rawErr;
      }
    }
  }

  return { success: true, message: 'Rental already removed or not found' };
}

module.exports = {
  getAllRentals,
  getRentalById,
  createRental,
  updateRental,
  deleteRental,
  terminateRental: deleteRental
};
