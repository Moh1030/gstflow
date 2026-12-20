import React from 'react';

const STATUS_CFG = {
  VALID: { cls: 'valid', label: 'Valid' },
  WARNING: { cls: 'warning', label: 'Warning' },
  ERROR: { cls: 'error', label: 'Error' },
  INFO: { cls: 'info', label: 'Info' }
};

export function StatusBadge({ status, label: customLabel }) {
  const cfg = STATUS_CFG[status] || STATUS_CFG.INFO;
  return (
    <span className={`status-cell ${cfg.cls}`} data-status={status || 'INFO'}>
      <span className="status-dot" aria-hidden="true" />
      <span>{customLabel || cfg.label}</span>
    </span>
  );
}
