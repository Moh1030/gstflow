// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { VerifyFileView } from '../VerifyFileView.jsx';

describe('VerifyFileView public signature verifier page', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('submits selected export file to /api/verify-file and displays authentic & modified states', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          ok: true,
          status: 'authentic',
          fileType: 'xlsx',
          keyId: 'gstflow-k2',
          recomputedDigest: 'abc123'.repeat(10),
          metadata: { business: 'SAMPLE Traders', period: '2026-11' }
        })
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          ok: true,
          status: 'modified',
          fileType: 'ca_pack_zip',
          keyId: 'gstflow-k2',
          reason: 'PACK_CONTENT_MISMATCH',
          recomputedDigest: 'def456'.repeat(10)
        })
      });

    const { container } = render(<VerifyFileView />);
    const input = container.querySelector('#verify-file-input');
    const file1 = new File(['dummy-xlsx'], 'gstflow-2026-11.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
    fireEvent.change(input, { target: { files: [file1] } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify signature' }));

    await waitFor(() => {
      expect(screen.getByText('Signature and checksum verified')).toBeTruthy();
      expect(screen.getByText('Authentic')).toBeTruthy();
      expect(screen.getByText('gstflow-k2')).toBeTruthy();
    });

    const file2 = new File(['bad-zip'], 'ca-pack.zip', { type: 'application/zip' });
    fireEvent.change(input, { target: { files: [file2] } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify signature' }));

    await waitFor(() => {
      expect(screen.getByText('File contents do not match signature')).toBeTruthy();
      expect(screen.getByText('Modified')).toBeTruthy();
      expect(screen.getByText('PACK_CONTENT_MISMATCH')).toBeTruthy();
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
