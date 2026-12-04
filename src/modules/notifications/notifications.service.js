const prisma = require('../../config/prisma');
const db = require('../../config/db');
const auditService = require('../audit/audit.service');

const ALERT_SYNC_TTL_MS = 30 * 1000;
let _lastAlertSyncAt = 0;
let _alertSyncInFlight = null;

const RULE_CATEGORY_MAP = {
  overdue_payments: 'Financial',
  contract_ending: 'Operations',
  document_expiry: 'Compliance',
  oil_change_due: 'Maintenance',
  unpaid_tolls_tickets: 'Violations',
  missing_documents: 'Compliance',
  unresolved_accidents: 'Risk',
  vehicles_awaiting_inspection: 'Fleet'
};

const RULE_DESCRIPTION_MAP = {
  overdue_payments: 'Alert when a driver or corporate customer has an outstanding balance past the due date.',
  contract_ending: 'Reminder prior to rental agreement termination for scheduled vehicle return or lease renewal.',
  document_expiry: 'Warning before driver CDL/license, vehicle registration, or commercial liability policy expires.',
  oil_change_due: 'Alert triggered when vehicle reaches scheduled oil change date or 5,000-mile synthetic oil interval threshold.',
  unpaid_tolls_tickets: 'Notice for unpaid municipal traffic violations, disputed tickets, or toll citations.',
  missing_documents: 'Flag alert when an active driver or lease is missing required compliance documents.',
  unresolved_accidents: 'Escalation alert for open accident incidents awaiting adjuster report or claim settlement.',
  vehicles_awaiting_inspection: 'Notification when vehicles require physical pickup, return, or safety inspection clearance.'
};

const EVENT_TO_TAB_MAP = {
  overdue_payments: 'drivers',
  contract_ending: 'rentals',
  contract_expiry: 'rentals',
  document_expiry: 'documents',
  oil_change_due: 'maintenance',
  unpaid_tolls_tickets: 'tolls-tickets',
  missing_documents: 'documents',
  unresolved_accidents: 'inspections',
  vehicles_awaiting_inspection: 'inspections'
};

const RECIPIENT_CODE_TO_LABEL = {
  owner: 'Owner',
  finance: 'Billing Team',
  rental_operations: 'Rental Operations',
  secondary_admin: 'Secondary Admin',
  fleet_maintenance: 'Fleet Techs',
  compliance_officer: 'Compliance Officer',
  claims_manager: 'Claims Manager'
};

function leadDaysToLabel(days) {
  const n = Number(days);
  if (!n || n <= 0) return 'Real-time (Immediate)';
  if (n === 1) return '1 Day Before';
  if (n === 3) return '3 Days Before';
  if (n === 5) return '5 Days Before';
  if (n === 7) return '7 Days Before';
  if (n === 14) return '14 Days Before';
  if (n === 30) return '30 Days Before';
  return `${n} Days Before`;
}

function labelToLeadDays(label, fallbackDays = 0) {
  if (!label) return Number(fallbackDays) || 0;
  const lower = String(label).toLowerCase();
  if (lower.includes('real-time') || lower.includes('immediate')) return 0;
  if (lower.includes('weekly')) return 7;
  if (lower.includes('500 miles')) return 3;
  const match = lower.match(/(\d+)/);
  if (match) return parseInt(match[1], 10);
  return Number(fallbackDays) || 0;
}

function parseRecipientsDisplay(raw) {
  if (!raw) return 'All Admins';
  if (Array.isArray(raw)) {
    return raw.map((r) => RECIPIENT_CODE_TO_LABEL[r] || r).join(', ');
  }
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.map((r) => RECIPIENT_CODE_TO_LABEL[r] || r).join(', ');
    }
  } catch (e) {}
  return String(raw);
}

function encodeRecipientsForDb(str) {
  if (Array.isArray(str)) return JSON.stringify(str);
  const reverse = Object.fromEntries(
    Object.entries(RECIPIENT_CODE_TO_LABEL).map(([k, v]) => [v.toLowerCase(), k])
  );
  const parts = String(str || 'All Admins')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => reverse[p.toLowerCase()] || p);
  return JSON.stringify(parts);
}

async function getSettingValue(key, defaultVal = null) {
  const row = await db('settings').where({ setting_key: key }).first().catch(() => null);
  return row ? row.setting_value : defaultVal;
}

async function upsertSetting(key, val, desc) {
  const existing = await db('settings').where({ setting_key: key }).first();
  if (existing) {
    await db('settings')
      .where({ setting_key: key })
      .update({ setting_value: String(val), updated_at: db.fn.now() });
  } else {
    await db('settings').insert({
      setting_key: key,
      setting_value: String(val),
      description: desc || '',
      created_at: db.fn.now(),
      updated_at: db.fn.now()
    });
  }
}

function formatRule(r, ruleMetaMap = {}) {
  const meta = ruleMetaMap[r.event_type] || {};
  const active = Boolean(r.is_active);
  const email = active && (r.channel === 'email' || r.channel === 'both');
  const sms = active && (r.channel === 'sms' || r.channel === 'both');

  return {
    id: Number(r.id),
    code: `EVT-${String(r.id).padStart(2, '0')}`,
    eventType: r.event_type,
    event: r.title,
    category: meta.category || RULE_CATEGORY_MAP[r.event_type] || 'Operations',
    description: meta.description || RULE_DESCRIPTION_MAP[r.event_type] || r.title,
    email,
    sms,
    channel: r.channel,
    isActive: active,
    leadTimeDays: Number(r.lead_time_days || 0),
    leadTime: meta.leadTime || leadDaysToLabel(r.lead_time_days),
    recipients: parseRecipientsDisplay(r.recipients)
  };
}

function getCooldownMs(dedupWindow) {
  switch (dedupWindow) {
    case '12 hours':
      return 12 * 60 * 60 * 1000;
    case '24 hours':
      return 24 * 60 * 60 * 1000;
    case '48 hours':
      return 48 * 60 * 60 * 1000;
    case 'Weekly':
      return 7 * 24 * 60 * 60 * 1000;
    case 'Until Resolved':
      return Infinity;
    default:
      return 24 * 60 * 60 * 1000;
  }
}

function formatTimeAgo(dateVal) {
  if (!dateVal) return 'Just now';
  const diffMs = Math.max(0, Date.now() - new Date(dateVal).getTime());
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function formatTimestamp(dateVal) {
  if (!dateVal) return '';
  const d = new Date(dateVal);
  if (isNaN(d.getTime())) return String(dateVal);
  return d.toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

async function getNotificationSettings() {
  const [rules, dedupWindow, rawRuleMeta] = await Promise.all([
    prisma.notification_rules.findMany({ orderBy: { id: 'asc' } }),
    getSettingValue('notification_dedup_window', '24 hours'),
    getSettingValue('notification_rule_meta', '{}')
  ]);

  let ruleMetaMap = {};
  try {
    ruleMetaMap = JSON.parse(rawRuleMeta || '{}');
  } catch (e) {}

  return {
    dedupWindow: dedupWindow || '24 hours',
    rules: rules.map((r) => formatRule(r, ruleMetaMap))
  };
}

async function updateNotificationSettings(payload = {}, userId = 1) {
  const { dedupWindow, rules } = payload;

  if (dedupWindow) {
    await upsertSetting(
      'notification_dedup_window',
      dedupWindow,
      'Cooldown window to suppress duplicate notification alerts'
    );
  }

  let existingMeta = {};
  try {
    const raw = await getSettingValue('notification_rule_meta', '{}');
    existingMeta = JSON.parse(raw || '{}');
  } catch (e) {}

  if (Array.isArray(rules)) {
    for (const item of rules) {
      const ruleId = item.id ? BigInt(item.id) : null;
      const whereClause = ruleId
        ? { id: ruleId }
        : item.eventType
          ? { event_type: item.eventType }
          : null;
      if (!whereClause) continue;

      const existing = await prisma.notification_rules.findFirst({ where: whereClause });
      if (!existing) continue;

      const emailOn = Boolean(item.email);
      const smsOn = Boolean(item.sms);
      const isActive = emailOn || smsOn;
      const channel = emailOn && smsOn ? 'both' : smsOn ? 'sms' : 'email';
      const leadTimeDays = labelToLeadDays(item.leadTime, item.leadTimeDays ?? existing.lead_time_days);

      await prisma.notification_rules.update({
        where: { id: existing.id },
        data: {
          channel,
          is_active: isActive,
          lead_time_days: leadTimeDays,
          recipients: encodeRecipientsForDb(item.recipients),
          updated_at: new Date()
        }
      });

      existingMeta[existing.event_type] = {
        ...(existingMeta[existing.event_type] || {}),
        leadTime: item.leadTime || leadDaysToLabel(leadTimeDays),
        category: item.category || RULE_CATEGORY_MAP[existing.event_type] || 'Operations',
        description: item.description || RULE_DESCRIPTION_MAP[existing.event_type] || existing.title
      };
    }

    await upsertSetting(
      'notification_rule_meta',
      JSON.stringify(existingMeta),
      'Extended UI metadata for notification rules'
    );
  }

  await auditService.createAuditLog({
    userId: userId || 1,
    module: 'Settings',
    action: 'Edit',
    entityType: 'Notification Rules',
    record: `Dedup: ${dedupWindow || '24 hours'} (${Array.isArray(rules) ? rules.length : 0} rules)`,
    oldValues: null,
    newValues: `Updated notification rules and deduplication window in MySQL`,
    notes: 'Saved notification delivery channels, lead times, and deduplication window to MySQL.'
  }).catch(() => {});

  _lastAlertSyncAt = 0;
  return getNotificationSettings();
}

/**
 * Evaluate real live MySQL records against active notification_rules and sync into alert_history.
 * Uses batched reads, no-op write skipping, an in-flight lock, and a 30s cooldown to avoid N+1 latency.
 */
async function syncLiveAlerts({ force = false } = {}) {
  const nowMs = Date.now();
  if (!force && nowMs - _lastAlertSyncAt < ALERT_SYNC_TTL_MS) {
    return;
  }
  if (_alertSyncInFlight) {
    return _alertSyncInFlight;
  }

  _alertSyncInFlight = runSyncLiveAlerts()
    .then(() => {
      _lastAlertSyncAt = Date.now();
    })
    .finally(() => {
      _alertSyncInFlight = null;
    });

  return _alertSyncInFlight;
}

async function runSyncLiveAlerts() {
  const now = new Date();
  const todayStart = new Date(now.toISOString().split('T')[0]);

  const [
    rules,
    dedupWindow,
    allAlertHistory,
    driversWithBalance,
    activeRentals,
    openTickets,
    maintenanceList,
    maintenanceVehicles,
    documents,
    insurancePolicies,
    openAccidents
  ] = await Promise.all([
    prisma.notification_rules.findMany({ orderBy: { id: 'asc' } }),
    getSettingValue('notification_dedup_window', '24 hours'),
    prisma.alert_history.findMany({ orderBy: { id: 'desc' } }).catch(() => []),
    prisma.drivers.findMany({
      where: { archived_at: null, balance: { gt: 0 } },
      select: { id: true, first_name: true, last_name: true, balance: true, email: true }
    }).catch(() => []),
    prisma.rentals.findMany({
      where: { status: { in: ['active', 'renewed'] } },
      include: {
        drivers: { select: { id: true, first_name: true, last_name: true, email: true } },
        vehicles: { select: { id: true, make: true, model: true, plate: true } }
      }
    }).catch(() => []),
    prisma.tolls_tickets.findMany({
      where: { is_toll: false, status: { not: 'paid' } },
      include: {
        drivers: { select: { first_name: true, last_name: true } },
        vehicles: { select: { make: true, model: true, plate: true } }
      }
    }).catch(() => []),
    prisma.maintenance_records.findMany({
      where: { status: { in: ['scheduled', 'in_progress'] } },
      include: {
        vehicles: { select: { id: true, make: true, model: true, plate: true } }
      }
    }).catch(() => []),
    prisma.vehicles.findMany({
      where: { archived_at: null, status: 'maintenance' },
      select: { id: true, make: true, model: true, plate: true, mileage: true }
    }).catch(() => []),
    prisma.documents.findMany({
      where: { expiry_date: { not: null } }
    }).catch(() => []),
    prisma.insurance_policies.findMany({
      where: { status: 'active' }
    }).catch(() => []),
    prisma.accidents.findMany({
      where: { status: { not: 'resolved' } },
      include: { vehicles: { select: { make: true, model: true, plate: true } } }
    }).catch(() => [])
  ]);

  const ruleMap = new Map(rules.map((r) => [r.event_type, r]));

  // Build in-memory lookup of newest existing alert per (event_type, entity_type, entity_id)
  const existingByKey = new Map();
  let staleDemoAlertId = null;
  for (const row of allAlertHistory) {
    if (
      !staleDemoAlertId &&
      row.event_type === 'contract_expiry' &&
      String(row.message || '').includes('RNT-2024-001')
    ) {
      staleDemoAlertId = row.id;
    }
    const key = `${row.event_type}:${row.related_entity_type || ''}:${row.related_entity_id ?? ''}`;
    if (!existingByKey.has(key)) {
      existingByKey.set(key, row);
    }
  }

  if (staleDemoAlertId) {
    const hasDemoContract = activeRentals.some((r) => r.contract_no === 'RNT-2024-001');
    if (!hasDemoContract) {
      await prisma.alert_history.delete({ where: { id: staleDemoAlertId } }).catch(() => {});
    }
  }

  const candidates = [];

  // 1. Overdue Driver Balances
  const overdueRule = ruleMap.get('overdue_payments');
  if (!overdueRule || overdueRule.is_active) {
    if (driversWithBalance.length > 0) {
      const totalBal = driversWithBalance.reduce((s, d) => s + Number(d.balance || 0), 0);
      const topDriver = driversWithBalance[0];
      candidates.push({
        rule: overdueRule,
        event_type: 'overdue_payments',
        title: `${driversWithBalance.length} Driver${driversWithBalance.length > 1 ? 's' : ''} with Outstanding Balance ($${totalBal.toLocaleString()})`,
        severity: 'warning',
        message: `${topDriver.first_name} ${topDriver.last_name} owes $${Number(topDriver.balance).toLocaleString()} (${driversWithBalance.length} total driver accounts due).`,
        related_entity_type: 'drivers',
        related_entity_id: topDriver.id
      });
    }
  }

  // 2. Upcoming Rental Contract Expirations
  const rentalRule = ruleMap.get('contract_ending');
  if (!rentalRule || rentalRule.is_active) {
    const windowDays = Math.max(Number(rentalRule?.lead_time_days || 7), 14);
    const cutoff = new Date(todayStart.getTime() + windowDays * 24 * 60 * 60 * 1000);
    for (const r of activeRentals) {
      if (r.end_date && new Date(r.end_date) <= cutoff) {
        const vehLabel = r.vehicles ? `${r.vehicles.make} ${r.vehicles.model} (${r.vehicles.plate})` : `Vehicle #${r.vehicle_id}`;
        const drvLabel = r.drivers ? `${r.drivers.first_name} ${r.drivers.last_name}` : 'Driver';
        const endStr = new Date(r.end_date).toISOString().split('T')[0];
        candidates.push({
          rule: rentalRule,
          event_type: 'contract_ending',
          title: `Lease Contract ${r.contract_no} Ending (${endStr})`,
          severity: new Date(r.end_date) < todayStart ? 'danger' : 'warning',
          message: `${drvLabel} — ${vehLabel} lease ends on ${endStr}.`,
          related_entity_type: 'rentals',
          related_entity_id: r.id
        });
      }
    }
  }

  // 3. Unpaid / Open Tolls & Traffic Violations
  const tollRule = ruleMap.get('unpaid_tolls_tickets');
  if (!tollRule || tollRule.is_active) {
    for (const t of openTickets) {
      const vehLabel = t.vehicles ? `${t.vehicles.make} ${t.vehicles.model} (${t.vehicles.plate})` : `Vehicle #${t.vehicle_id}`;
      const isOverdue = t.due_date && new Date(t.due_date) < todayStart;
      candidates.push({
        rule: tollRule,
        event_type: 'unpaid_tolls_tickets',
        title: `Unpaid Violation #${t.violation_number} ($${Number(t.amount || 0).toFixed(0)})`,
        severity: isOverdue ? 'danger' : 'warning',
        message: `${vehLabel} — ${t.violation_type} (${t.status}) requires settlement.`,
        related_entity_type: 'tolls_tickets',
        related_entity_id: t.id
      });
    }
  }

  // 4. Oil Change / Maintenance Due
  const oilRule = ruleMap.get('oil_change_due');
  if (!oilRule || oilRule.is_active) {
    const leadDays = Number(oilRule?.lead_time_days || 3);
    const cutoff = new Date(todayStart.getTime() + leadDays * 24 * 60 * 60 * 1000);
    for (const m of maintenanceList) {
      if (!m.service_date || new Date(m.service_date) <= cutoff) {
        const vehLabel = m.vehicles ? `${m.vehicles.make} ${m.vehicles.model} (${m.vehicles.plate})` : `Vehicle #${m.vehicle_id}`;
        candidates.push({
          rule: oilRule,
          event_type: 'oil_change_due',
          title: `${m.service_type} (${vehLabel})`,
          severity: m.status === 'in_progress' ? 'info' : 'warning',
          message: `Scheduled maintenance on ${vehLabel} (${m.status}).`,
          related_entity_type: 'maintenance_records',
          related_entity_id: m.id
        });
      }
    }
  }

  // 5. Expiring Compliance Documents & Insurance
  const docRule = ruleMap.get('document_expiry');
  if (!docRule || docRule.is_active) {
    const leadDays = Number(docRule?.lead_time_days || 14);
    const cutoff = new Date(todayStart.getTime() + leadDays * 24 * 60 * 60 * 1000);
    for (const doc of documents) {
      if (doc.expiry_date && new Date(doc.expiry_date) <= cutoff) {
        const expStr = new Date(doc.expiry_date).toISOString().split('T')[0];
        candidates.push({
          rule: docRule,
          event_type: 'document_expiry',
          title: `Document Expiring: ${doc.title}`,
          severity: new Date(doc.expiry_date) < todayStart ? 'danger' : 'warning',
          message: `${doc.document_type} expires on ${expStr}.`,
          related_entity_type: 'documents',
          related_entity_id: doc.id
        });
      }
    }
    for (const pol of insurancePolicies) {
      if (pol.expiry_date && new Date(pol.expiry_date) <= cutoff) {
        const expStr = new Date(pol.expiry_date).toISOString().split('T')[0];
        candidates.push({
          rule: docRule,
          event_type: 'document_expiry',
          title: `Insurance Policy Expiring (${pol.policy_number || pol.provider})`,
          severity: new Date(pol.expiry_date) < todayStart ? 'danger' : 'warning',
          message: `${pol.provider} policy expires on ${expStr}.`,
          related_entity_type: 'insurance_policies',
          related_entity_id: pol.id
        });
      }
    }
  }

  // 6. Unresolved Accidents
  const accRule = ruleMap.get('unresolved_accidents');
  if (!accRule || accRule.is_active) {
    for (const acc of openAccidents) {
      const vehLabel = acc.vehicles ? `${acc.vehicles.make} ${acc.vehicles.model} (${acc.vehicles.plate})` : `Vehicle #${acc.vehicle_id}`;
      candidates.push({
        rule: accRule,
        event_type: 'unresolved_accidents',
        title: `Open Accident Incident (${vehLabel})`,
        severity: 'danger',
        message: acc.description || `Incident on ${vehLabel} (${acc.status}).`,
        related_entity_type: 'accidents',
        related_entity_id: acc.id
      });
    }
  }

  // 7. Vehicles in Maintenance / Inspection Hold
  const inspRule = ruleMap.get('vehicles_awaiting_inspection');
  if (!inspRule || inspRule.is_active) {
    for (const v of maintenanceVehicles) {
      candidates.push({
        rule: inspRule,
        event_type: 'vehicles_awaiting_inspection',
        title: `Vehicle Inspection / Maintenance Hold (${v.plate})`,
        severity: 'info',
        message: `${v.make} ${v.model} (${v.plate}) is in maintenance awaiting clearance.`,
        related_entity_type: 'vehicles',
        related_entity_id: v.id
      });
    }
  }

  const cooldownMs = getCooldownMs(dedupWindow);
  const toUpdate = [];
  const toCreate = [];

  for (const c of candidates) {
    const key = `${c.event_type}:${c.related_entity_type || ''}:${c.related_entity_id ?? ''}`;
    const existing = existingByKey.get(key) || null;

    if (existing) {
      const ageMs = now.getTime() - new Date(existing.created_at).getTime();
      const stillWithinCooldown =
        cooldownMs === Infinity ? !existing.resolved_at : ageMs < cooldownMs;

      if (!existing.resolved_at) {
        // Only write to DB if alert text/severity actually changed
        const changed =
          existing.title !== c.title ||
          existing.severity !== c.severity ||
          (existing.message || '') !== (c.message || '');
        if (changed) {
          toUpdate.push({
            id: existing.id,
            title: c.title,
            severity: c.severity,
            message: c.message
          });
        }
        continue;
      }

      if (stillWithinCooldown) {
        continue;
      }
    }

    toCreate.push({
      rule_id: c.rule ? c.rule.id : null,
      event_type: c.event_type,
      title: c.title,
      severity: c.severity,
      message: c.message,
      related_entity_type: c.related_entity_type,
      related_entity_id: c.related_entity_id
    });
  }

  const writeTasks = [];
  if (toCreate.length > 0) {
    writeTasks.push(
      prisma.alert_history.createMany({ data: toCreate }).catch(() => {})
    );
  }
  for (const u of toUpdate) {
    writeTasks.push(
      prisma.alert_history.update({
        where: { id: u.id },
        data: {
          title: u.title,
          severity: u.severity,
          message: u.message,
          updated_at: now
        }
      }).catch(() => {})
    );
  }

  if (writeTasks.length > 0) {
    await Promise.all(writeTasks);
  }
}

async function getAlerts({ onlyUnresolved = false, sync = true } = {}) {
  if (sync) {
    await syncLiveAlerts().catch((err) => {
      console.warn('Alert sync warning:', err?.message);
    });
  }

  const [alerts, rules] = await Promise.all([
    prisma.alert_history.findMany({
      where: onlyUnresolved ? { resolved_at: null } : undefined,
      orderBy: [{ resolved_at: 'asc' }, { updated_at: 'desc' }, { id: 'desc' }]
    }),
    prisma.notification_rules.findMany()
  ]);

  const ruleById = new Map(rules.map((r) => [String(r.id), r]));
  const ruleByType = new Map(rules.map((r) => [r.event_type, r]));

  return alerts.map((a) => {
    const rule = (a.rule_id ? ruleById.get(String(a.rule_id)) : null) || ruleByType.get(a.event_type);
    const channelLabel = !rule
      ? 'System Alert'
      : rule.channel === 'both'
        ? 'Email + SMS'
        : rule.channel === 'sms'
          ? 'SMS'
          : 'Email';
    const recipientLabel = rule ? parseRecipientsDisplay(rule.recipients) : 'All Admins';

    return {
      id: `ALT-${String(a.id).padStart(4, '0')}`,
      rawId: Number(a.id),
      ruleId: a.rule_id ? Number(a.rule_id) : null,
      eventType: a.event_type,
      event: rule?.title || a.event_type,
      title: a.title,
      record: a.related_entity_type && a.related_entity_id
        ? `${a.related_entity_type.toUpperCase()} #${a.related_entity_id}`
        : a.title,
      channel: channelLabel,
      recipient: recipientLabel,
      timestamp: formatTimestamp(a.updated_at || a.created_at),
      timeAgo: formatTimeAgo(a.updated_at || a.created_at),
      createdAt: a.created_at,
      resolvedAt: a.resolved_at,
      status: a.resolved_at ? 'Resolved' : 'Unresolved',
      severity: a.severity,
      message: a.message || a.title,
      notes: a.message || '',
      targetTab: EVENT_TO_TAB_MAP[a.event_type] || 'dashboard'
    };
  });
}

async function toggleAlertStatus(id, resolved, userId = 1) {
  const numId = typeof id === 'string' && id.startsWith('ALT-')
    ? parseInt(id.replace('ALT-', ''), 10)
    : parseInt(id, 10);

  if (!numId || isNaN(numId)) {
    const err = new Error(`Alert #${id} not found`);
    err.status = 404;
    throw err;
  }

  const existing = await prisma.alert_history.findUnique({ where: { id: BigInt(numId) } });
  if (!existing) {
    const err = new Error(`Alert #${id} not found`);
    err.status = 404;
    throw err;
  }

  const shouldResolve = resolved !== undefined ? Boolean(resolved) : !existing.resolved_at;

  await prisma.alert_history.update({
    where: { id: existing.id },
    data: {
      resolved_at: shouldResolve ? new Date() : null,
      resolved_by: shouldResolve ? BigInt(userId || 1) : null,
      updated_at: new Date()
    }
  });

  await auditService.createAuditLog({
    userId: userId || 1,
    module: 'Settings',
    action: 'Edit',
    entityType: 'Notification Alert',
    record: `ALT-${String(numId).padStart(4, '0')} (${existing.title})`,
    oldValues: existing.resolved_at ? 'Resolved' : 'Unresolved',
    newValues: shouldResolve ? 'Resolved' : 'Unresolved',
    notes: `Marked alert ${shouldResolve ? 'Resolved' : 'Unresolved'} in MySQL alert_history.`
  }).catch(() => {});

  const all = await getAlerts({ sync: false });
  return all.find((a) => a.rawId === numId) || null;
}

module.exports = {
  getNotificationSettings,
  updateNotificationSettings,
  syncLiveAlerts,
  getAlerts,
  toggleAlertStatus
};
