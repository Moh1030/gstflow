// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { ShareView } from '../ShareView.jsx';
import { ShareLinksPanel } from '../../components/ShareLinksPanel.jsx';

const SAMPLE_SNAPSHOT = {
  ok: true,
  notice: 'Prepared data, not a GST return. Verify with your CA before filing.',
  shareLink: {
    id: 'link-1',
    expiresAt: '2026-12-30T00:00:00.000Z',
    maskBuyerPii: true,
    accessCount: 2,
    lastAccessedAt: '2026-12-20T10:00:00.000Z'
  },
  business: {
    id: 'biz-1',
    legalName: 'SAMPLE Share Traders Pvt Ltd',
    gstin: '19AABCS1429B1Z1'
  },
  run: {
    id: 'run-1',
    period: '2026-11',
    uploadVersion: 2,
    approvalStatus: 'reviewed',
    rulesVersion: 'IN_GST_2025_V2',
    checksum: 'a'.repeat(64),
    summaries: {
      reportableTotals: {
        taxableValue: 6000,
        igst: 1080,
        cgst: 0,
        sgst: 0,
        totalTax: 1080
      },
      reconciliation: { isReconciled: true },
      byCategory: {
        B2B: { count: 1, taxableValue: 5000, igst: 900, cgst: 0, sgst: 0, totalTax: 900 },
        B2CS: { count: 1, taxableValue: 1000, igst: 180, cgst: 0, sgst: 0, totalTax: 180 }
      },
      hsnSummary: [{ hsnCode: '85183000', gstRate: 18, count: 2, taxableValue: 6000, totalTax: 1080 }],
      stateSummary: [{ stateCode: '29', stateName: 'Karnataka', supplyType: 'INTERSTATE', count: 2, taxableValue: 6000, totalTax: 1080 }],
      taxRateSummary: [{ gstRate: 18, count: 2, taxableValue: 6000, totalTax: 1080 }]
    }
  },
  transactions: [
    {
      rowIndex: 2,
      invoiceNumber: 'SAMPLE-B2B-01',
      invoiceDate: '2026-11-05',
      buyerGstin: '29AAACP1234C1ZX',
      buyerName: 'SAMPLE Acme Corp',
      hsnCode: '85183000',
      gstRate: 18,
      classification: { gstCategory: 'B2B' },
      calculatedTax: { taxableValue: 5000, totalTax: 900 },
      validation: { status: 'VALID', issues: [] }
    },
    {
      rowIndex: 3,
      invoiceNumber: 'SAMPLE-B2C-02',
      invoiceDate: '2026-11-06',
      buyerGstin: null,
      buyerName: 'Personal details masked',
      hsnCode: '85183000',
      gstRate: 18,
      classification: { gstCategory: 'B2CS' },
      calculatedTax: { taxableValue: 1000, totalTax: 180 },
      validation: { status: 'WARNING', issues: [{ severity: 'WARNING', message: 'Check HSN sample' }] }
    }
  ]
};

describe('ShareView public CA snapshot page & ShareLinksPanel', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders approved snapshot with metadata, masked B2C PII, tabs & Download CA Pack link', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => SAMPLE_SNAPSHOT
    });

    render(<ShareView token="tok-abc" />);

    expect(await screen.findByText('SAMPLE Share Traders Pvt Ltd')).toBeTruthy();
    expect(screen.getByText(/Prepared data, not a GST return\./i)).toBeTruthy();
    expect(screen.getByText(/19AABCS1429B1Z1/)).toBeTruthy();
    expect(screen.getByText(/IN_GST_2025_V2/)).toBeTruthy();
    expect(screen.getByText('a'.repeat(64))).toBeTruthy();
    expect(screen.getByText('2 reportable (₹6,000.00)')).toBeTruthy();
    expect(screen.getByText('Reconciled')).toBeTruthy();

    const dlLinks = screen.getAllByRole('link', { name: /Download CA Pack/i });
    expect(dlLinks[0].getAttribute('href')).toBe('/api/share/tok-abc/ca-pack');

    // Switch to B2CS tab and confirm masked PII
    fireEvent.click(screen.getByRole('tab', { name: 'B2CS' }));
    expect(screen.getByText('Personal details masked')).toBeTruthy();

    // Switch to B2B tab
    fireEvent.click(screen.getByRole('tab', { name: 'B2B' }));
    expect(screen.getByText('SAMPLE Acme Corp')).toBeTruthy();

    // Switch to Warnings/Errors tab
    fireEvent.click(screen.getByRole('tab', { name: 'Warnings/Errors' }));
    expect(screen.getByText('Check HSN sample')).toBeTruthy();
  });

  it('renders friendly error states for expired, revoked, and unreviewed links', async () => {
    for (const [code, heading] of [
      ['SHARE_LINK_EXPIRED', 'Share link expired'],
      ['SHARE_LINK_REVOKED', 'Share link revoked'],
      ['APPROVAL_REQUIRED', 'Run awaiting re-approval']
    ]) {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: false,
        json: async () => ({ ok: false, error: { code, message: code } })
      });
      render(<ShareView token={`tok-${code}`} />);
      expect(await screen.findByText(heading)).toBeTruthy();
      cleanup();
    }
  });

  it('lets business owner create, copy, and revoke a share link in ShareLinksPanel', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true, links: [] }) })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          ok: true,
          shareUrl: 'http://localhost:5173/share/rawtok123',
          link: { id: 'link-99', run_id: 'run-1', expires_at: '2026-12-30T00:00:00Z', access_count: 0 }
        })
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          ok: true,
          links: [{ id: 'link-99', run_id: 'run-1', expires_at: '2026-12-30T00:00:00Z', access_count: 0, revoked_at: null }]
        })
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ ok: true, link: { id: 'link-99', revoked_at: '2026-12-20T12:00:00Z' } })
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          ok: true,
          links: [{ id: 'link-99', run_id: 'run-1', expires_at: '2026-12-30T00:00:00Z', access_count: 0, revoked_at: '2026-12-20T12:00:00Z' }]
        })
      });

    render(<ShareLinksPanel businessId="biz-1" authToken="jwt-owner" defaultRunId="run-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Create share link' }));

    expect(await screen.findByText(/http:\/\/localhost:5173\/share\/rawtok123/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeTruthy();

    fireEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/businesses/biz-1/share-links/link-99/revoke',
      expect.objectContaining({ method: 'POST' })
    );
  });
});
