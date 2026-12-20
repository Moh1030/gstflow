// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { DashboardView } from '../DashboardView.jsx';

describe('DashboardView period preparation checklist', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders empty state with sample load trigger and GST portal reminders', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        reminders: [
          {
            id: 'rem-1',
            return_type: 'GSTR-1',
            period: '2026-11',
            due_date: '2026-12-11',
            note: 'Verify on the GST portal'
          }
        ]
      })
    });

    const onLoadSample = vi.fn();
    render(
      <DashboardView
        processedData={null}
        approvalStatus="pending_review"
        lastExportMeta={null}
        selectedPeriod="ALL"
        authToken="test-token"
        onNavigate={vi.fn()}
        onLoadSample={onLoadSample}
        busy={false}
      />
    );

    expect(screen.getByText('Preparation ledger')).toBeTruthy();
    expect(screen.getByText('Period checklist')).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByText('2026-12-11')).toBeTruthy();
    });
    expect(screen.getAllByText(/Verify on the GST portal/i).length).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getAllByRole('button', { name: 'Load sample report' })[0]);
    expect(onLoadSample).toHaveBeenCalledTimes(1);
  });

  it('renders period checklist rows with counts, warnings, and reviewed status', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, reminders: [] })
    });

    const onNavigate = vi.fn();
    render(
      <DashboardView
        processedData={{
          periods: ['2026-11'],
          batch: {
            transactions: [
              {
                invoiceDate: '2026-11-05',
                calculatedTax: { taxableValue: 5000, totalTax: 900 },
                classification: { gstCategory: 'B2B' },
                validation: { status: 'WARNING' }
              }
            ]
          }
        }}
        approvalStatus="pending_review"
        lastExportMeta={null}
        selectedPeriod="2026-11"
        onSelectPeriod={vi.fn()}
        onNavigate={onNavigate}
        busy={false}
      />
    );

    expect(screen.getByText('2026-11')).toBeTruthy();
    expect(screen.getByText('1 warning')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Review 1 warning' }));
    expect(onNavigate).toHaveBeenCalledWith('review:warnings');
  });
});
