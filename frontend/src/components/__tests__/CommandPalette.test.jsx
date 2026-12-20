// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import '../../i18n/index.js';
import { CommandPalette } from '../CommandPalette.jsx';

describe('CommandPalette keyboard navigation', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('filters commands by query and runs selected command on Enter', () => {
    const onNavExport = vi.fn();
    const onToggleTheme = vi.fn();
    const onClose = vi.fn();

    render(
      <CommandPalette
        open
        onClose={onClose}
        commands={[
          { id: 'nav:dashboard', label: 'Dashboard', group: 'Navigate', action: vi.fn() },
          { id: 'nav:export', label: 'Export workbook', group: 'Navigate', action: onNavExport },
          { id: 'act:theme', label: 'Toggle dark theme', group: 'Appearance', action: onToggleTheme }
        ]}
      />
    );

    const input = screen.getByLabelText('Command palette search');
    fireEvent.change(input, { target: { value: 'export' } });

    expect(screen.getByText('Export workbook')).toBeTruthy();
    expect(screen.queryByText('Dashboard')).toBeNull();

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onNavExport).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
