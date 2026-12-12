import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { GetTheApp } from './GetTheApp';

describe('GetTheApp', () => {
  it('offers the Android download and explains iOS', () => {
    render(<GetTheApp />);
    expect(screen.getByRole('link', { name: /download for android/i }).getAttribute('href')).toMatch(/MOTECH-ENERGY\.apk$/);
    expect(screen.getByText(/iPhone/i)).toBeTruthy();
  });
});
