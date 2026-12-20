import crypto from 'node:crypto';

export const AUDIT_GENESIS_HASH = '0'.repeat(64);

export function canonicalizeAuditValue(value) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    return value.map(canonicalizeAuditValue);
  }
  if (typeof value === 'object') {
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      const child = value[key];
      if (child !== undefined) {
        sorted[key] = canonicalizeAuditValue(child);
      }
    }
    return sorted;
  }
  return value;
}

export function computeAuditRowHash(prevHash, row) {
  const canonicalPayload = canonicalizeAuditValue({
    id: row.id,
    business_id: row.business_id ?? '',
    actor_user_id: row.actor_user_id ?? '',
    actor_role: row.actor_role ?? '',
    action: row.action ?? '',
    entity_type: row.entity_type ?? '',
    entity_id: row.entity_id ?? '',
    metadata_json: row.metadata_json || {},
    created_at: row.created_at ?? ''
  });

  return crypto
    .createHash('sha256')
    .update(`${prevHash || AUDIT_GENESIS_HASH}|${JSON.stringify(canonicalPayload)}`)
    .digest('hex');
}

/**
 * Verifies an ordered sequence of audit_log entries belonging to one business chain.
 */
export function verifyAuditChainRows(rows = []) {
  const ordered = [...rows].sort((a, b) => Number(a.id) - Number(b.id));
  let expectedPrev = AUDIT_GENESIS_HASH;
  let checkedCount = 0;

  for (const row of ordered) {
    checkedCount += 1;

    if (row.prev_hash !== expectedPrev) {
      return {
        valid: false,
        checkedCount,
        brokenId: row.id,
        reason: 'PREV_HASH_MISMATCH',
        tipHash: checkedCount > 1 ? expectedPrev : null
      };
    }

    const expectedHash = computeAuditRowHash(row.prev_hash, row);
    if (row.row_hash !== expectedHash) {
      return {
        valid: false,
        checkedCount,
        brokenId: row.id,
        reason: 'ROW_HASH_MISMATCH',
        tipHash: checkedCount > 1 ? expectedPrev : null
      };
    }

    expectedPrev = row.row_hash;
  }

  return {
    valid: true,
    checkedCount,
    brokenId: null,
    reason: null,
    tipHash: checkedCount > 0 ? expectedPrev : null
  };
}

/**
 * Runs periodic tamper-evidence verification across all businesses and triggers alert callback on breaks.
 */
export async function runNightlyAuditVerification(
  store,
  { logger = null, onAlert = null } = {}
) {
  const businessIds = await store.listBusinessesForAuditVerification();
  const results = [];
  const brokenChains = [];

  for (const businessId of businessIds) {
    const verification = await store.verifyAuditLogChainAsSystem(businessId);
    const record = { businessId, ...verification };
    results.push(record);
    if (!verification.valid) {
      brokenChains.push(record);
      logger?.error(
        {
          businessId,
          brokenId: verification.brokenId,
          reason: verification.reason,
          checkedCount: verification.checkedCount
        },
        'ALERT: Tampered or broken audit_log hash chain detected'
      );
    }
  }

  const summary = {
    verifiedAt: new Date().toISOString(),
    valid: brokenChains.length === 0,
    businessesChecked: businessIds.length,
    brokenChains,
    results
  };

  if (brokenChains.length > 0 && typeof onAlert === 'function') {
    await onAlert(summary);
  }

  return summary;
}
