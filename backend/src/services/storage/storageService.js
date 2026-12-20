export function assertPathBelongsToBusiness(storagePath, businessId) {
  const firstSlash = String(storagePath || '').indexOf('/');
  const prefix = firstSlash > 0 ? storagePath.slice(0, firstSlash) : '';
  if (prefix !== businessId) {
    const err = new Error('Storage path does not belong to the requested business.');
    err.status = 403;
    err.code = 'FORBIDDEN_STORAGE_PATH';
    throw err;
  }
}

export async function issueSignedUploadUrl(store, ctx, businessId, payload) {
  return store.createSignedUploadUrl(ctx, businessId, payload);
}

export async function issueSignedDownloadUrl(store, ctx, businessId, payload) {
  assertPathBelongsToBusiness(payload.storagePath, businessId);
  return store.createSignedDownloadUrl(ctx, businessId, payload);
}
