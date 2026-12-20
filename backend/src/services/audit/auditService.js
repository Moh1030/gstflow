const BLOCKED_METADATA_KEYS = new Set([
  'buyername',
  'buyergstin',
  'gstin',
  'sellergstin',
  'csvtext',
  'rawrow',
  'source_row_json',
  'password',
  'token'
]);

/**
 * Strips any accidental PII or seller tax figures before writing audit metadata.
 */
export function sanitizeAuditMetadata(metadata = {}) {
  const safe = {};
  for (const [k, v] of Object.entries(metadata || {})) {
    if (BLOCKED_METADATA_KEYS.has(k.toLowerCase())) {
      continue;
    }
    safe[k] = v;
  }
  return safe;
}

export async function recordAuditEvent(
  store,
  ctx,
  { businessId, actorRole = null, action, entityType, entityId, metadata = {} }
) {
  return store.appendAuditLog(ctx, {
    businessId,
    actorUserId: ctx.user.id,
    actorRole,
    action,
    entityType,
    entityId: String(entityId),
    metadata: sanitizeAuditMetadata(metadata)
  });
}
