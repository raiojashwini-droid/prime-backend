const db = require('../../config/db');

const REVERSED_STATUSES = new Set(['Reversed', 'Reversed & Offset']);

/**
 * Compute real net balances per driver from active MySQL `ledger_entries`.
 * Charges add to balance; Paid/Cleared payments and Applied credits/adjustments subtract.
 * Reversed originals and linked `reversal` audit rows are excluded to prevent double-counting.
 *
 * @param {Array<number|string>} driverIds - Optional list of numeric driver IDs to scope the result map.
 * @returns {Promise<Map<number, { charges: number, payments: number, credits: number, netBalance: number }>>}
 */
async function getDriverLedgerBalanceMap(driverIds = []) {
  const normalizedIds = driverIds
    .map((id) => Number(id))
    .filter((n) => !Number.isNaN(n) && n > 0);

  const balanceMap = new Map();
  for (const id of normalizedIds) {
    balanceMap.set(id, { charges: 0, payments: 0, credits: 0, netBalance: 0 });
  }

  const [rentalRows, ledgerRows] = await Promise.all([
    db('rentals').select('id', 'driver_id').catch(() => []),
    db('ledger_entries')
      .whereIn('entry_type', ['charge', 'payment', 'credit', 'adjustment'])
      .select('id', 'driver_id', 'rental_id', 'entry_type', 'amount', 'status')
      .catch(() => [])
  ]);

  const rentalToDriver = new Map();
  for (const r of rentalRows) {
    if (r.id && r.driver_id) {
      rentalToDriver.set(Number(r.id), Number(r.driver_id));
    }
  }

  const idFilter = normalizedIds.length > 0 ? new Set(normalizedIds) : null;

  for (const row of ledgerRows) {
    const statusStr = String(row.status || '').trim();
    if (REVERSED_STATUSES.has(statusStr)) continue;

    const resolvedDriverId = row.driver_id
      ? Number(row.driver_id)
      : row.rental_id
        ? rentalToDriver.get(Number(row.rental_id)) || null
        : null;

    if (!resolvedDriverId) continue;
    if (idFilter && !idFilter.has(resolvedDriverId)) continue;

    let bucket = balanceMap.get(resolvedDriverId);
    if (!bucket) {
      bucket = { charges: 0, payments: 0, credits: 0, netBalance: 0 };
      balanceMap.set(resolvedDriverId, bucket);
    }

    const amt = Number(row.amount || 0);
    if (row.entry_type === 'charge') {
      bucket.charges += amt;
    } else if (row.entry_type === 'payment') {
      if (!statusStr || statusStr === 'Paid' || statusStr === 'Cleared') {
        bucket.payments += amt;
      }
    } else if (row.entry_type === 'credit' || row.entry_type === 'adjustment') {
      if (!statusStr || statusStr === 'Applied') {
        bucket.credits += amt;
      }
    }
  }

  for (const [id, b] of balanceMap.entries()) {
    b.charges = Math.round(b.charges * 100) / 100;
    b.payments = Math.round(b.payments * 100) / 100;
    b.credits = Math.round(b.credits * 100) / 100;
    b.netBalance = Math.max(0, Math.round((b.charges - b.payments - b.credits) * 100) / 100);
    balanceMap.set(id, b);
  }

  return balanceMap;
}

module.exports = {
  REVERSED_STATUSES,
  getDriverLedgerBalanceMap
};
