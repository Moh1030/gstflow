// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { SettingsView } from '../SettingsView.jsx';

describe('SettingsView Active sessions & Sign out everywhere (Task A7)', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('loads active sessions and triggers sign-out-everywhere', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).includes('/api/health')) {
        return { ok: true, json: async () => ({ ok: true, supabaseConfigured: true }) };
      }
      if (String(url).includes('/api/auth/sessions')) {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            sessions: [
              {
                id: 'aaaaaaaa-1111-2222-3333-444444444444',
                aal: 'aal2',
                last_seen_at: '2026-12-20T14:00:00Z',
                is_current: true
              }
            ]
          })
        };
      }
      if (String(url).includes('/api/auth/sign-out-everywhere')) {
        return {
          ok: true,
          json: async () => ({ ok: true, revokedCount: 1 })
        };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    });

    const { container } = render(<SettingsView subView="business" />);
    const tokenInput = container.querySelector('#biz-jwt');
    fireEvent.change(tokenInput, { target: { value: 'demo-session-jwt' } });

    await waitFor(() => {
      expect(screen.getByText('Current session')).toBeTruthy();
      expect(screen.getByText('aal2')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Sign out everywhere' }));

    await waitFor(() => {
      expect(screen.getByText(/Signed out everywhere \(1 session\(s\) revoked\)/)).toBeTruthy();
    });
    expect(fetchMock).toHaveBeenCalled();
  });
});
