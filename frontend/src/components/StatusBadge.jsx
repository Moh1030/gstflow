import React from 'react';
import { CheckCircle2, AlertTriangle, XCircle, MinusCircle } from 'lucide-react';

const STATUS_CFG = {
  VALID: { cls: 'valid', label: 'Valid', Icon: CheckCircle2 },
  WARNING: { cls: 'warning', label: 'Warning', Icon: AlertTriangle },
  ERROR: { cls: 'error', label: 'Error', Icon: XCircle },
  INFO: { cls: 'info', label: 'Info', Icon: MinusCircle }
};

export function StatusBadge({ status }) {
  const key = String(status || 'INFO').toUpperCase();
  const cfg = STATUS_CFG[key] || STATUS_CFG.INFO;
  const Icon = cfg.Icon;

  return (
    <span className={`status-cell ${cfg.cls}`}>
      <Icon size={14} strokeWidth={2} aria-hidden="true" />
      <span>{cfg.label}</span>
    </span>
  );
}
