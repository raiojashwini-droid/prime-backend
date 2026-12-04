const db = require('../../config/db');

function parseChecklist(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return { ...raw };
  try {
    return JSON.parse(raw);
  } catch (e) {
    return {};
  }
}

function mapInspectionType(typeStr) {
  const lower = String(typeStr || 'routine').toLowerCase();
  if (lower.includes('pickup') || lower.includes('check-out')) return 'pickup';
  if (lower.includes('return') || lower.includes('check-in')) return 'return';
  return 'routine';
}

function parseInspectionDateTime(dateStr, timeStr) {
  if (!dateStr) return null;
  const cleanDate = String(dateStr).split('T')[0];
  let hours = 10;
  let minutes = 0;

  if (timeStr) {
    const match12 = String(timeStr).trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
    const match24 = String(timeStr).trim().match(/^(\d{1,2}):(\d{2})$/);
    if (match12) {
      hours = parseInt(match12[1], 10);
      minutes = parseInt(match12[2], 10);
      const meridiem = match12[3].toUpperCase();
      if (meridiem === 'PM' && hours < 12) hours += 12;
      if (meridiem === 'AM' && hours === 12) hours = 0;
    } else if (match24) {
      hours = parseInt(match24[1], 10);
      minutes = parseInt(match24[2], 10);
    }
  }

  const hh = String(Math.min(23, Math.max(0, hours))).padStart(2, '0');
  const mm = String(Math.min(59, Math.max(0, minutes))).padStart(2, '0');
  return `${cleanDate} ${hh}:${mm}:00`;
}

function mapPhotoTag(label) {
  const lower = String(label || '').toLowerCase();
  if (lower.includes('front')) return 'exterior_front';
  if (lower.includes('rear') || lower.includes('back')) return 'exterior_back';
  if (lower.includes('driver') || lower.includes('left')) return 'exterior_left';
  if (lower.includes('passenger') || lower.includes('right')) return 'exterior_right';
  if (lower.includes('dashboard') || lower.includes('odometer')) return 'dashboard_odometer';
  if (lower.includes('interior') || lower.includes('cabin')) return 'interior';
  return 'other';
}

function buildChecklistData(data = {}, existingChecklist = {}) {
  return {
    ...existingChecklist,
    exteriorCondition: data.exteriorCondition !== undefined ? data.exteriorCondition : (existingChecklist.exteriorCondition || 'Good'),
    interiorCondition: data.interiorCondition !== undefined ? data.interiorCondition : (existingChecklist.interiorCondition || 'Clean'),
    tiresCondition: data.tiresCondition !== undefined ? data.tiresCondition : (existingChecklist.tiresCondition || 'Good (8/32")'),
    windshieldStatus: data.windshieldStatus !== undefined ? data.windshieldStatus : (existingChecklist.windshieldStatus || 'Clear / No Cracks'),
    spareTirePresent: data.spareTirePresent !== undefined ? Boolean(data.spareTirePresent) : (existingChecklist.spareTirePresent !== undefined ? existingChecklist.spareTirePresent : true),
    damageClassification: data.damageClassification !== undefined ? data.damageClassification : (existingChecklist.damageClassification || 'No Damage'),
    existingDamage: data.existingDamage !== undefined ? data.existingDamage : (existingChecklist.existingDamage || 'None'),
    newDamage: data.newDamage !== undefined ? data.newDamage : (existingChecklist.newDamage || 'None'),
    inspector: data.inspector !== undefined ? data.inspector : (existingChecklist.inspector || 'Unassigned'),
    driverName: data.driver !== undefined ? data.driver : (existingChecklist.driverName || null),
    driverId: data.driverId !== undefined ? data.driverId : (existingChecklist.driverId || null),
    driverSignature: data.driverSignature !== undefined ? data.driverSignature : (existingChecklist.driverSignature || ''),
    time: data.time !== undefined ? data.time : (existingChecklist.time || null),
    photos: Array.isArray(data.photos) ? data.photos : (existingChecklist.photos || [])
  };
}

/**
 * Format an inspection row for frontend
 */
function formatInspection(row, dbPhotos = []) {
  if (!row) return null;

  const checklist = parseChecklist(row.condition_checklist);

  const dateObj = row.inspection_date ? new Date(row.inspection_date) : new Date();
  const dateStr = !isNaN(dateObj.getTime()) ? dateObj.toISOString().split('T')[0] : new Date().toISOString().split('T')[0];
  const fallbackTime = !isNaN(dateObj.getTime())
    ? dateObj.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true })
    : '10:00 AM';

  const typeMap = {
    pickup: 'Check-out (Pickup)',
    return: 'Check-in (Return)',
    routine: 'Routine Fleet Audit'
  };

  const joinedDriver = row.driver_first_name
    ? `${row.driver_first_name} ${row.driver_last_name || ''}`.trim()
    : null;
  const resolvedDriverName = String(checklist.driverName || joinedDriver || 'Unassigned').trim() || 'Unassigned';

  const hydratedPhotos = Array.isArray(checklist.photos) && checklist.photos.length > 0
    ? checklist.photos
    : dbPhotos.map((p) => ({
        id: Number(p.id),
        label: p.caption || p.tag || 'Inspection Photo',
        url: p.photo_url
      }));

  return {
    id: `INS-${String(row.id).padStart(3, '0')}`,
    rawId: row.id,
    inspectionNumber: row.inspection_no || `INSP-${String(row.id).padStart(4, '0')}`,
    type: typeMap[row.inspection_type] || row.inspection_type || 'Routine Fleet Audit',
    rawType: row.inspection_type,
    contractId: row.contract_no || (row.rental_id ? `RNT-${String(row.rental_id).padStart(3, '0')}` : 'N/A'),
    rentalId: row.rental_id || null,
    vehicle: row.vehicle_make && row.vehicle_model
      ? `${row.vehicle_make} ${row.vehicle_model}`
      : (row.vehicle_id ? `Vehicle #${row.vehicle_id}` : 'Unassigned'),
    vehicleId: row.vehicle_id ? `VEH-${String(row.vehicle_id).padStart(3, '0')}` : 'N/A',
    plate: row.vehicle_plate || '',
    driver: resolvedDriverName,
    driverId: checklist.driverId || (row.driver_id ? `DRV-${String(row.driver_id).padStart(3, '0')}` : null),
    driverSignature: checklist.driverSignature !== undefined && checklist.driverSignature !== ''
      ? checklist.driverSignature
      : (resolvedDriverName !== 'Unassigned' ? resolvedDriverName : ''),
    inspector: (checklist.inspector && checklist.inspector.trim()) || (row.inspector_name && row.inspector_name.trim()) || 'Unassigned',
    date: dateStr,
    time: checklist.time || fallbackTime,
    odometer: Number(row.odometer || 0),
    fuelLevel: row.fuel_level ? parseInt(String(row.fuel_level).replace(/[^0-9]/g, ''), 10) || 100 : 100,
    status: row.status || 'Passed',
    exteriorCondition: checklist.exteriorCondition || 'Good',
    interiorCondition: checklist.interiorCondition || 'Clean',
    tiresCondition: checklist.tiresCondition || 'Good (8/32")',
    windshieldStatus: checklist.windshieldStatus || 'Clear / No Cracks',
    spareTirePresent: checklist.spareTirePresent !== undefined ? checklist.spareTirePresent : true,
    damageClassification: checklist.damageClassification || 'No Damage',
    existingDamage: checklist.existingDamage || 'None',
    newDamage: checklist.newDamage || 'None',
    notes: row.notes || '',
    photos: hydratedPhotos,
    driverAcknowledged: Boolean(row.driver_acknowledged),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

/**
 * Format an accident row for frontend
 */
function formatAccident(row) {
  if (!row) return null;

  let details = {};
  try {
    details = typeof row.details === 'string'
      ? JSON.parse(row.details)
      : (row.details || {});
  } catch (e) {
    details = {};
  }

  const dateObj = row.accident_date ? new Date(row.accident_date) : new Date();
  const dateStr = dateObj.toISOString().split('T')[0];

  const statusMap = {
    reported: 'Open',
    under_investigation: 'Under Review',
    repair_pending: 'Repairs In Progress',
    resolved: 'Settled'
  };

  const insurancePaid = Number(details.insurancePaid || 0);
  const driverRecovered = Number(details.driverRecovered || 0);
  const amountRecovered = Number(
    details.amountRecovered !== undefined ? details.amountRecovered : (insurancePaid + driverRecovered)
  );
  const resolvedDisplayStatus = details.resolutionStatus || statusMap[row.status] || row.status || 'Open';

  return {
    id: `ACC-${String(row.id).padStart(3, '0')}`,
    rawId: row.id,
    incidentDate: dateStr,
    vehicle: row.vehicle_make && row.vehicle_model
      ? `${row.vehicle_make} ${row.vehicle_model}`
      : (row.vehicle_id ? `Vehicle #${row.vehicle_id}` : 'Unassigned'),
    vehicleId: row.vehicle_id ? `VEH-${String(row.vehicle_id).padStart(3, '0')}` : 'N/A',
    plate: row.vehicle_plate || '',
    driver: row.driver_first_name
      ? `${row.driver_first_name} ${row.driver_last_name || ''}`.trim()
      : 'Unassigned',
    driverId: row.driver_id ? `DRV-${String(row.driver_id).padStart(3, '0')}` : null,
    location: row.location || '',
    policeReportNumber: row.police_report_no && row.police_report_no !== 'N/A' ? row.police_report_no : '',
    thirdPartyInfo: details.thirdPartyInfo && details.thirdPartyInfo !== 'None reported' ? details.thirdPartyInfo : '',
    damage: row.description || '',
    damageDescription: row.description || '',
    repairEstimate: Number(row.estimated_damage || details.repairEstimate || 0),
    repairInvoiceNumber: details.repairInvoiceNumber && details.repairInvoiceNumber !== 'N/A' ? details.repairInvoiceNumber : '',
    repairInvoiceAmount: Number(details.repairInvoiceAmount !== undefined ? details.repairInvoiceAmount : (row.estimated_damage || 0)),
    repairInvoiceFile: details.repairInvoiceFile || '',
    assignedShop: details.assignedShop || '',
    insuranceCarrier: details.insuranceCarrier || '',
    claimNumber: details.claimNumber && details.claimNumber !== 'N/A' ? details.claimNumber : '',
    linkedPolicyId: details.linkedPolicyId ? String(details.linkedPolicyId) : '',
    deductibleTerms: details.deductibleTerms || '',
    deductibleAmount: Number(details.deductibleAmount !== undefined ? details.deductibleAmount : 0),
    driverCharge: Number(details.driverCharge !== undefined ? details.driverCharge : 0),
    insurancePaid,
    driverRecovered,
    amountRecovered,
    driverLiabilityStatus: details.driverLiabilityStatus || 'Under Review',
    driverChargeStatus: details.driverChargeStatus || 'Pending Assessment',
    driverInvoiceNumber: details.driverInvoiceNumber && details.driverInvoiceNumber !== 'N/A' ? details.driverInvoiceNumber : '',
    driverPaymentStatus: details.driverPaymentStatus || 'Pending',
    status: resolvedDisplayStatus,
    resolutionStatus: resolvedDisplayStatus,
    rawStatus: row.status,
    notes: details.notes || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

/**
 * Base Inspections Query
 */
function getInspectionsBaseQuery() {
  return db('inspections')
    .leftJoin('vehicles', 'inspections.vehicle_id', 'vehicles.id')
    .leftJoin('rentals', 'inspections.rental_id', 'rentals.id')
    .leftJoin('drivers', 'rentals.driver_id', 'drivers.id')
    .leftJoin('users', 'inspections.inspector_id', 'users.id')
    .select(
      'inspections.*',
      'vehicles.make as vehicle_make',
      'vehicles.model as vehicle_model',
      'vehicles.year as vehicle_year',
      'vehicles.plate as vehicle_plate',
      'rentals.contract_no as contract_no',
      'drivers.id as driver_id',
      'drivers.first_name as driver_first_name',
      'drivers.last_name as driver_last_name',
      'users.name as inspector_name'
    );
}

/**
 * Base Accidents Query
 */
function getAccidentsBaseQuery() {
  return db('accidents')
    .leftJoin('vehicles', 'accidents.vehicle_id', 'vehicles.id')
    .leftJoin('drivers', 'accidents.driver_id', 'drivers.id')
    .leftJoin('rentals', 'accidents.rental_id', 'rentals.id')
    .select(
      'accidents.*',
      'vehicles.make as vehicle_make',
      'vehicles.model as vehicle_model',
      'vehicles.plate as vehicle_plate',
      'drivers.first_name as driver_first_name',
      'drivers.last_name as driver_last_name'
    );
}

/**
 * Resolve vehicle ID from various input formats
 */
async function resolveVehicleId(input) {
  if (!input) return null;
  if (typeof input === 'number') return input;
  const str = String(input).trim();

  if (str.toUpperCase().startsWith('VEH-')) {
    const num = parseInt(str.toUpperCase().replace('VEH-', ''), 10);
    if (!isNaN(num)) {
      const v = await db('vehicles').where({ id: num }).first();
      if (v) return v.id;
    }
  }
  if (/^\d+$/.test(str)) {
    const v = await db('vehicles').where({ id: parseInt(str, 10) }).first();
    if (v) return v.id;
  }

  const plateMatch = str.match(/\(([^)]+)\)/);
  const plateCandidate = plateMatch ? plateMatch[1].trim() : str;
  const byPlate = await db('vehicles').whereRaw('LOWER(plate) = ?', [plateCandidate.toLowerCase()]).first();
  if (byPlate) return byPlate.id;

  const cleanName = str.replace(/\s*\([^)]*\)/, '').trim().toLowerCase();
  if (cleanName) {
    const byName = await db('vehicles')
      .whereRaw("LOWER(CONCAT(make, ' ', model)) = ?", [cleanName])
      .first();
    if (byName) return byName.id;

    const byNameLike = await db('vehicles')
      .whereRaw("LOWER(CONCAT(make, ' ', model)) LIKE ?", [`%${cleanName}%`])
      .first();
    if (byNameLike) return byNameLike.id;
  }
  return null;
}

/**
 * Resolve rental ID from contractId / rentalId or vehicle fallback (for creates only)
 */
async function resolveRentalId(data, vId, fallbackActiveForVehicle = false) {
  if (data.contractId === 'N/A' || data.contractId === '') return null;
  if (data.rentalId) return data.rentalId;
  if (data.contractId && data.contractId !== 'N/A') {
    const r = await db('rentals').where({ contract_no: data.contractId }).first();
    if (r) return r.id;
  }
  if (fallbackActiveForVehicle && vId && data.contractId === undefined) {
    const r = await db('rentals').where({ vehicle_id: vId, status: 'active' }).first();
    if (r) return r.id;
  }
  return null;
}

/**
 * Sync short photo URLs to inspection_photos table (long data URLs remain in condition_checklist.photos)
 */
async function syncInspectionPhotos(inspectionId, photos) {
  if (!inspectionId || !Array.isArray(photos)) return;
  await db('inspection_photos').where({ inspection_id: inspectionId }).del().catch(() => {});

  const rows = photos
    .filter((p) => p && typeof p.url === 'string' && p.url.trim() && p.url.length <= 500)
    .map((p) => ({
      inspection_id: inspectionId,
      photo_url: p.url.trim(),
      caption: String(p.label || 'Inspection Photo').slice(0, 255),
      tag: mapPhotoTag(p.label),
      created_at: db.fn.now(),
      updated_at: db.fn.now()
    }));

  if (rows.length > 0) {
    await db('inspection_photos').insert(rows).catch(() => {});
  }
}

/**
 * Resolve driver ID from various input formats
 */
async function resolveDriverId(input) {
  if (!input || input === 'Unassigned') return null;
  if (typeof input === 'number') return input;
  const str = String(input).trim();
  if (str.toUpperCase().startsWith('DRV-')) {
    const num = parseInt(str.toUpperCase().replace('DRV-', ''), 10);
    if (!isNaN(num)) {
      if (num > 100) {
        const d = await db('drivers').where({ id: num - 100 }).first();
        if (d) return d.id;
      }
      const d = await db('drivers').where({ id: num }).first();
      if (d) return d.id;
    }
  }
  if (/^\d+$/.test(str)) {
    const d = await db('drivers').where({ id: parseInt(str, 10) }).first();
    if (d) return d.id;
  }
  const byFullName = await db('drivers')
    .whereRaw("LOWER(CONCAT(first_name, ' ', COALESCE(last_name, ''))) = ?", [str.toLowerCase()])
    .first();
  if (byFullName) return byFullName.id;

  const firstName = str.split(' ')[0];
  const byName = await db('drivers').whereRaw('LOWER(first_name) = ?', [firstName.toLowerCase()]).first();
  if (byName) return byName.id;
  return null;
}

/**
 * Get all inspections with filters
 */
async function getAllInspections(filters = {}) {
  let query = getInspectionsBaseQuery().orderBy('inspections.inspection_date', 'desc').orderBy('inspections.id', 'desc');

  if (filters.vehicleId) {
    const vId = await resolveVehicleId(filters.vehicleId);
    if (vId) query = query.where('inspections.vehicle_id', vId);
  }

  if (filters.status && filters.status !== 'All') {
    query = query.where('inspections.status', filters.status);
  }

  const [rows, allPhotos] = await Promise.all([
    query,
    db('inspection_photos').select('*').catch(() => [])
  ]);

  const photoMap = new Map();
  for (const p of allPhotos) {
    const k = String(p.inspection_id);
    if (!photoMap.has(k)) photoMap.set(k, []);
    photoMap.get(k).push(p);
  }

  return rows.map((row) => formatInspection(row, photoMap.get(String(row.id)) || []));
}

/**
 * Get inspection by ID
 */
async function getInspectionById(id) {
  const numId = typeof id === 'string' && id.startsWith('INS-')
    ? parseInt(id.replace('INS-', ''), 10)
    : parseInt(id, 10);

  if (!numId || isNaN(numId)) {
    const err = new Error(`Inspection #${id} not found`);
    err.status = 404;
    throw err;
  }

  const [row, photos] = await Promise.all([
    getInspectionsBaseQuery().where('inspections.id', numId).first(),
    db('inspection_photos').where({ inspection_id: numId }).select('*').catch(() => [])
  ]);
  if (!row) {
    const err = new Error(`Inspection #${id} not found`);
    err.status = 404;
    throw err;
  }
  return formatInspection(row, photos);
}

/**
 * Create a new inspection
 */
async function createInspection(data, inspectorId = 1) {
  let vId = await resolveVehicleId(data.vehicleId || data.plate || data.vehicle);
  if (!vId) {
    const firstVehicle = await db('vehicles').select('id').first();
    vId = firstVehicle ? firstVehicle.id : null;
  }

  const rentalId = await resolveRentalId(data, vId, true);
  const resolvedDId = await resolveDriverId(data.driverId || data.driver);
  const typeInput = mapInspectionType(data.type);
  const inspectionDateTime = parseInspectionDateTime(data.date, data.time);

  const checklistData = buildChecklistData({
    ...data,
    driverId: resolvedDId ? `DRV-${String(resolvedDId).padStart(3, '0')}` : (data.driverId || null)
  });

  const [newId] = await db('inspections').insert({
    inspection_no: data.inspectionNumber || 'PENDING',
    vehicle_id: vId,
    rental_id: rentalId,
    inspector_id: inspectorId,
    inspection_type: typeInput,
    inspection_date: inspectionDateTime || db.fn.now(),
    odometer: Number(data.odometer || 0),
    fuel_level: data.fuelLevel !== undefined ? `${data.fuelLevel}%` : '100%',
    status: data.status || 'Passed',
    condition_checklist: JSON.stringify(checklistData),
    notes: data.notes || '',
    driver_acknowledged: data.driverAcknowledged ? 1 : 0,
    created_at: db.fn.now(),
    updated_at: db.fn.now()
  });

  if (!data.inspectionNumber) {
    await db('inspections').where({ id: newId }).update({
      inspection_no: `INSP-${String(newId).padStart(4, '0')}`
    });
  }

  await syncInspectionPhotos(newId, checklistData.photos);

  if (vId && data.odometer !== undefined && Number(data.odometer) > 0) {
    await db('vehicles').where({ id: vId }).update({ mileage: Number(data.odometer) }).catch(() => {});
  }

  return getInspectionById(newId);
}

/**
 * Update an existing inspection
 */
async function updateInspection(id, updates) {
  const numId = typeof id === 'string' && id.startsWith('INS-')
    ? parseInt(id.replace('INS-', ''), 10)
    : parseInt(id, 10);

  if (!numId || isNaN(numId)) {
    const err = new Error(`Inspection #${id} not found`);
    err.status = 404;
    throw err;
  }

  const existing = await db('inspections').where({ id: numId }).first();
  if (!existing) {
    const err = new Error(`Inspection #${id} not found`);
    err.status = 404;
    throw err;
  }

  const patch = { updated_at: db.fn.now() };

  let targetVehicleId = existing.vehicle_id;
  if (updates.vehicleId || updates.plate || updates.vehicle) {
    const vId = await resolveVehicleId(updates.vehicleId || updates.plate || updates.vehicle);
    if (vId) {
      patch.vehicle_id = vId;
      targetVehicleId = vId;
    }
  }

  if (updates.contractId !== undefined || updates.rentalId !== undefined) {
    patch.rental_id = await resolveRentalId(updates, targetVehicleId, false);
  }

  if (updates.type) {
    patch.inspection_type = mapInspectionType(updates.type);
  }
  if (updates.inspectionNumber) {
    patch.inspection_no = updates.inspectionNumber;
  }
  if (updates.date) {
    const dt = parseInspectionDateTime(updates.date, updates.time);
    if (dt) patch.inspection_date = dt;
  }

  if (updates.status) patch.status = updates.status;
  if (updates.notes !== undefined) patch.notes = updates.notes;
  if (updates.odometer !== undefined) patch.odometer = Number(updates.odometer);
  if (updates.fuelLevel !== undefined) patch.fuel_level = `${updates.fuelLevel}%`;
  if (updates.driverAcknowledged !== undefined) patch.driver_acknowledged = updates.driverAcknowledged ? 1 : 0;

  const existingChecklist = parseChecklist(existing.condition_checklist);
  const resolvedDId = updates.driver !== undefined || updates.driverId !== undefined
    ? await resolveDriverId(updates.driverId || updates.driver)
    : null;

  const updatedChecklist = buildChecklistData(
    {
      ...updates,
      ...(resolvedDId ? { driverId: `DRV-${String(resolvedDId).padStart(3, '0')}` } : {})
    },
    existingChecklist
  );
  patch.condition_checklist = JSON.stringify(updatedChecklist);

  await db('inspections').where({ id: numId }).update(patch);

  if (Array.isArray(updates.photos)) {
    await syncInspectionPhotos(numId, updatedChecklist.photos);
  }

  if (targetVehicleId && updates.odometer !== undefined && Number(updates.odometer) > 0) {
    await db('vehicles').where({ id: targetVehicleId }).update({ mileage: Number(updates.odometer) }).catch(() => {});
  }

  return getInspectionById(numId);
}

/**
 * Delete inspection
 */
async function deleteInspection(id) {
  const numId = typeof id === 'string' && id.startsWith('INS-')
    ? parseInt(id.replace('INS-', ''), 10)
    : parseInt(id, 10);

  if (!numId || isNaN(numId)) {
    const err = new Error(`Inspection #${id} not found`);
    err.status = 404;
    throw err;
  }

  const deletedCount = await db('inspections').where({ id: numId }).del();
  if (deletedCount === 0) {
    const err = new Error(`Inspection #${id} not found`);
    err.status = 404;
    throw err;
  }
  return { success: true, message: `Inspection #${id} deleted` };
}

/**
 * Get all accidents
 */
async function getAllAccidents() {
  const rows = await getAccidentsBaseQuery().orderBy('accidents.accident_date', 'desc');
  return rows.map(formatAccident);
}

/**
 * Get accident by ID
 */
async function getAccidentById(id) {
  const numId = typeof id === 'string' && id.startsWith('ACC-')
    ? parseInt(id.replace('ACC-', ''), 10)
    : parseInt(id, 10);

  if (!numId || isNaN(numId)) {
    const err = new Error(`Accident #${id} not found`);
    err.status = 404;
    throw err;
  }

  const row = await getAccidentsBaseQuery().where('accidents.id', numId).first();
  if (!row) {
    const err = new Error(`Accident #${id} not found`);
    err.status = 404;
    throw err;
  }
  return formatAccident(row);
}

const ACCIDENT_STATUS_TO_DB = {
  Open: 'reported',
  Reported: 'reported',
  'Under Review': 'under_investigation',
  'Under Investigation': 'under_investigation',
  Disputed: 'under_investigation',
  'Repairs In Progress': 'repair_pending',
  'Repair Pending': 'repair_pending',
  Settled: 'resolved',
  Resolved: 'resolved'
};

/**
 * Idempotently sync an assessed accident driver charge into Accounting ledger_entries.
 */
async function syncAccidentChargeToLedger(accidentId) {
  const row = await db('accidents').where({ id: Number(accidentId) }).first().catch(() => null);
  if (!row || !row.driver_id) return;

  let details = {};
  try {
    details = typeof row.details === 'string' ? JSON.parse(row.details) : (row.details || {});
  } catch {
    details = {};
  }

  const chargeAmount = Number(details.driverCharge || 0);
  const existingLedger = await db('ledger_entries')
    .where('entry_type', 'charge')
    .whereRaw('metadata LIKE ?', [`%"accidentId":${Number(row.id)}%`])
    .where(function () {
      this.whereNull('status').orWhereNotIn('status', ['Reversed', 'Reversed & Offset']);
    })
    .first()
    .catch(() => null);

  if (!chargeAmount || chargeAmount <= 0) return;

  const driver = await db('drivers').where({ id: row.driver_id }).first().catch(() => null);
  const driverName = driver ? `${driver.first_name || ''} ${driver.last_name || ''}`.trim() : '';

  let rentalId = row.rental_id ? Number(row.rental_id) : null;
  let rentalCode = '';
  if (rentalId) {
    const r = await db('rentals').where({ id: rentalId }).first().catch(() => null);
    if (r) rentalCode = r.contract_no || '';
  } else {
    const r = await db('rentals')
      .where({ driver_id: row.driver_id })
      .modify((qb) => {
        if (row.vehicle_id) qb.orderByRaw('CASE WHEN vehicle_id = ? THEN 0 ELSE 1 END', [row.vehicle_id]);
      })
      .orderBy('id', 'desc')
      .first()
      .catch(() => null);
    if (r) {
      rentalId = Number(r.id);
      rentalCode = r.contract_no || '';
    }
  }

  let entryDate = new Date().toISOString().split('T')[0];
  if (row.accident_date) {
    const parsed = new Date(row.accident_date);
    if (!Number.isNaN(parsed.getTime())) entryDate = parsed.toISOString().split('T')[0];
  }

  const roundedAmt = Math.round(chargeAmount * 100) / 100;
  const desc = `Accident #ACC-${String(row.id).padStart(3, '0')} driver deductible / damage charge${details.claimNumber ? ` (Claim ${details.claimNumber})` : ''}`;

  if (existingLedger) {
    await db('ledger_entries').where({ id: existingLedger.id }).update({
      driver_id: Number(row.driver_id),
      rental_id: rentalId,
      amount: roundedAmt,
      description: desc,
      driver_name: driverName,
      rental_code: rentalCode,
      entry_date: entryDate,
      updated_at: db.fn.now()
    });
    return;
  }

  await db('ledger_entries').insert({
    driver_id: Number(row.driver_id),
    rental_id: rentalId,
    entry_type: 'charge',
    amount: roundedAmt,
    category: 'Accident Deductible',
    description: desc,
    status: 'Posted',
    driver_name: driverName,
    rental_code: rentalCode,
    entry_date: entryDate,
    metadata: JSON.stringify({
      accidentId: Number(row.id),
      claimNumber: details.claimNumber || ''
    })
  });
}

/**
 * Create an accident
 */
async function createAccident(data) {
  let vId = await resolveVehicleId(data.vehicleId || data.vehicle || data.plate);
  if (!vId) {
    const firstVehicle = await db('vehicles').select('id').first();
    vId = firstVehicle ? firstVehicle.id : null;
  }

  let dId = await resolveDriverId(data.driverId || data.driver);
  if (!dId && data.driver && data.driver !== 'Unassigned') {
    const matchD = await db('drivers')
      .whereRaw('LOWER(CONCAT(first_name, " ", COALESCE(last_name, ""))) LIKE ?', [`%${data.driver.toLowerCase()}%`])
      .first();
    if (matchD) dId = matchD.id;
  }

  let rentalId = data.rentalId || null;
  if (!rentalId && vId) {
    const r = await db('rentals').where({ vehicle_id: vId, status: 'active' }).first();
    if (r) rentalId = r.id;
  }

  const insurancePaid = Number(data.insurancePaid || 0);
  const driverRecovered = Number(data.driverRecovered || 0);
  const amountRecovered = Number(
    data.amountRecovered !== undefined ? data.amountRecovered : (insurancePaid + driverRecovered)
  );
  const displayResolutionStatus = data.resolutionStatus || data.status || 'Open';

  const details = {
    thirdPartyInfo: data.thirdPartyInfo || '',
    repairEstimate: Number(data.repairEstimate || 0),
    repairInvoiceNumber: data.repairInvoiceNumber || '',
    repairInvoiceAmount: Number(data.repairInvoiceAmount !== undefined ? data.repairInvoiceAmount : (data.repairEstimate || 0)),
    repairInvoiceFile: data.repairInvoiceFile || '',
    insuranceCarrier: data.insuranceCarrier || '',
    claimNumber: data.claimNumber || '',
    linkedPolicyId: data.linkedPolicyId ? String(data.linkedPolicyId) : '',
    deductibleTerms: data.deductibleTerms || '',
    deductibleAmount: Number(data.deductibleAmount !== undefined ? data.deductibleAmount : 0),
    driverCharge: Number(data.driverCharge !== undefined ? data.driverCharge : 0),
    insurancePaid,
    driverRecovered,
    amountRecovered,
    resolutionStatus: displayResolutionStatus,
    driverLiabilityStatus: data.driverLiabilityStatus || 'Under Review',
    driverChargeStatus: Number(data.driverCharge || 0) > 0 ? 'Billed to Driver' : (data.driverChargeStatus || 'Pending Assessment'),
    driverInvoiceNumber: data.driverInvoiceNumber || '',
    driverPaymentStatus: data.driverPaymentStatus || 'Pending',
    assignedShop: data.assignedShop || '',
    notes: data.notes || ''
  };

  const [newId] = await db('accidents').insert({
    vehicle_id: vId,
    driver_id: dId || null,
    rental_id: rentalId,
    accident_date: data.incidentDate ? `${String(data.incidentDate).split('T')[0]} 12:00:00` : db.fn.now(),
    location: data.location || '',
    description: data.damage || data.damageDescription || '',
    police_report_no: data.policeReportNumber || '',
    estimated_damage: Number(data.repairEstimate || 0),
    status: ACCIDENT_STATUS_TO_DB[displayResolutionStatus] || 'reported',
    details: JSON.stringify(details),
    created_at: db.fn.now(),
    updated_at: db.fn.now()
  });

  await syncAccidentChargeToLedger(newId);
  return getAccidentById(newId);
}

/**
 * Update an accident
 */
async function updateAccident(id, updates) {
  const numId = typeof id === 'string' && id.startsWith('ACC-')
    ? parseInt(id.replace('ACC-', ''), 10)
    : parseInt(id, 10);

  if (!numId || isNaN(numId)) {
    const err = new Error(`Accident #${id} not found`);
    err.status = 404;
    throw err;
  }

  const existing = await db('accidents').where({ id: numId }).first();
  if (!existing) {
    const err = new Error(`Accident #${id} not found`);
    err.status = 404;
    throw err;
  }

  const patch = { updated_at: db.fn.now() };
  if (updates.vehicle || updates.vehicleId || updates.plate) {
    const vId = await resolveVehicleId(updates.vehicleId || updates.vehicle || updates.plate);
    if (vId) patch.vehicle_id = vId;
  }
  if (updates.driver !== undefined || updates.driverId !== undefined) {
    if (updates.driver === 'Unassigned' || updates.driver === '') {
      patch.driver_id = null;
    } else {
      let dId = await resolveDriverId(updates.driverId || updates.driver);
      if (!dId && updates.driver) {
        const matchD = await db('drivers')
          .whereRaw('LOWER(CONCAT(first_name, " ", COALESCE(last_name, ""))) LIKE ?', [`%${String(updates.driver).trim().toLowerCase()}%`])
          .first();
        if (matchD) dId = matchD.id;
      }
      if (dId) patch.driver_id = dId;
    }
  }
  if (updates.incidentDate) {
    patch.accident_date = `${String(updates.incidentDate).split('T')[0]} 12:00:00`;
  }
  if (updates.location !== undefined) patch.location = updates.location;
  if (updates.damage !== undefined || updates.damageDescription !== undefined) {
    patch.description = updates.damage !== undefined ? updates.damage : updates.damageDescription;
  }
  if (updates.policeReportNumber !== undefined) patch.police_report_no = updates.policeReportNumber;
  if (updates.repairEstimate !== undefined) patch.estimated_damage = Number(updates.repairEstimate);

  const nextDisplayStatus = updates.resolutionStatus || updates.status;
  if (nextDisplayStatus && ACCIDENT_STATUS_TO_DB[nextDisplayStatus]) {
    patch.status = ACCIDENT_STATUS_TO_DB[nextDisplayStatus];
  }

  let existingDetails = {};
  try {
    existingDetails = JSON.parse(existing.details || '{}');
  } catch (e) {}

  const mergedDetails = {
    ...existingDetails,
    ...updates,
    linkedPolicyId: updates.linkedPolicyId !== undefined
      ? (updates.linkedPolicyId ? String(updates.linkedPolicyId) : '')
      : (existingDetails.linkedPolicyId || ''),
    repairInvoiceFile: updates.repairInvoiceFile !== undefined
      ? (updates.repairInvoiceFile || '')
      : (existingDetails.repairInvoiceFile || ''),
    assignedShop: updates.assignedShop !== undefined
      ? updates.assignedShop
      : (existingDetails.assignedShop || ''),
    driverCharge: updates.driverCharge !== undefined
      ? Number(updates.driverCharge || 0)
      : Number(existingDetails.driverCharge || 0),
    insurancePaid: updates.insurancePaid !== undefined
      ? Number(updates.insurancePaid || 0)
      : Number(existingDetails.insurancePaid || 0),
    driverRecovered: updates.driverRecovered !== undefined
      ? Number(updates.driverRecovered || 0)
      : Number(existingDetails.driverRecovered || 0),
    notes: updates.notes !== undefined ? updates.notes : (existingDetails.notes || '')
  };
  mergedDetails.amountRecovered = mergedDetails.insurancePaid + mergedDetails.driverRecovered;
  if (nextDisplayStatus) mergedDetails.resolutionStatus = nextDisplayStatus;
  if (mergedDetails.driverCharge > 0) mergedDetails.driverChargeStatus = 'Billed to Driver';

  patch.details = JSON.stringify(mergedDetails);

  await db('accidents').where({ id: numId }).update(patch);
  await syncAccidentChargeToLedger(numId);
  return getAccidentById(numId);
}

/**
 * Delete an accident
 */
async function deleteAccident(id) {
  const numId = typeof id === 'string' && id.startsWith('ACC-')
    ? parseInt(id.replace('ACC-', ''), 10)
    : parseInt(id, 10);

  if (!numId || isNaN(numId)) {
    const err = new Error(`Accident #${id} not found`);
    err.status = 404;
    throw err;
  }

  const deletedCount = await db('accidents').where({ id: numId }).del();
  if (deletedCount === 0) {
    const err = new Error(`Accident #${id} not found`);
    err.status = 404;
    throw err;
  }
  return { success: true, message: `Accident #${id} deleted` };
}

/**
 * Get inspections KPI stats
 */
async function getInspectionStats() {
  const totalInspections = await db('inspections').count('id as cnt').first();
  const passed = await db('inspections').where({ status: 'Passed' }).count('id as cnt').first();
  const flagged = await db('inspections')
    .whereIn('status', ['Damage Detected', 'Under Review', 'Flagged'])
    .count('id as cnt')
    .first();
  const accidents = await db('accidents').count('id as cnt').first();
  const unresolvedAccidents = await db('accidents').whereNot({ status: 'resolved' }).count('id as cnt').first();

  return {
    totalInspections: Number(totalInspections?.cnt || 0),
    passedCount: Number(passed?.cnt || 0),
    flaggedCount: Number(flagged?.cnt || 0),
    totalAccidents: Number(accidents?.cnt || 0),
    unresolvedAccidents: Number(unresolvedAccidents?.cnt || 0)
  };
}

module.exports = {
  getAllInspections,
  getInspectionById,
  createInspection,
  updateInspection,
  deleteInspection,
  getAllAccidents,
  getAccidentById,
  createAccident,
  updateAccident,
  deleteAccident,
  getInspectionStats
};
