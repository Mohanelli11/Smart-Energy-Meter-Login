import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AppDownloadPrompt } from './AppDownloadPrompt';

describe('AppDownloadPrompt', () => {
  it('offers the APK and can be dismissed', () => {
    const close = vi.fn();
    render(<AppDownloadPrompt onClose={close} onMore={() => {}} />);
    expect(screen.getByRole('link', { name: /download apk/i }).getAttribute('href')).toMatch(/\.apk$/);
    fireEvent.click(screen.getByText(/maybe later/i));
    expect(close).toHaveBeenCalled();
  });
});
