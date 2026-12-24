import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({
  canSelfUpdate: vi.fn(),
  checkForUpdate: vi.fn(),
  installUpdate: vi.fn(),
  onDownloadProgress: vi.fn()
}));
vi.mock('../native/appUpdate', async (orig) => ({ ...(await orig<typeof import('../native/appUpdate')>()), ...native }));

import { AppUpdateBanner } from './AppUpdateBanner';

const available = { installedVersionCode: 7, installedVersionName: '1.0.7', updateAvailable: true, latestVersionCode: 9, latestVersionName: '1.0.9', sizeBytes: 5_242_880 };

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  native.canSelfUpdate.mockReturnValue(true);
  native.onDownloadProgress.mockResolvedValue({ remove: vi.fn() });
});

describe('AppUpdateBanner', () => {
  it('shows nothing outside the Android app and never calls the plugin', () => {
    native.canSelfUpdate.mockReturnValue(false);
    const { container } = render(<AppUpdateBanner />);
    expect(container).toBeEmptyDOMElement();
    expect(native.checkForUpdate).not.toHaveBeenCalled();
  });

  it('shows nothing when the app is up to date', async () => {
    native.checkForUpdate.mockResolvedValue({ ...available, updateAvailable: false });
    const { container } = render(<AppUpdateBanner />);
    await waitFor(() => expect(native.checkForUpdate).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('offers the new version and installs it in place', async () => {
    native.checkForUpdate.mockResolvedValue(available);
    native.installUpdate.mockResolvedValue({ versionName: '1.0.9' });
    render(<AppUpdateBanner />);
    expect(await screen.findByText(/MoTech Energy 1\.0\.9/)).toBeInTheDocument();
    expect(screen.getByText(/5\.0 MB/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Update now' }));
    await waitFor(() => expect(native.installUpdate).toHaveBeenCalled());
    expect(await screen.findByText(/Confirm the install/)).toBeInTheDocument();
  });

  it('explains a permission or signing problem in plain words', async () => {
    native.checkForUpdate.mockResolvedValue(available);
    native.installUpdate.mockRejectedValue({ code: 'needs_permission', message: 'x' });
    render(<AppUpdateBanner />);
    fireEvent.click(await screen.findByRole('button', { name: 'Update now' }));
    expect(await screen.findByText(/Allow MoTech Energy to install updates/)).toBeInTheDocument();
    native.installUpdate.mockRejectedValue({ code: 'incompatible', message: 'Signed with a different key. Uninstall once.' });
    fireEvent.click(screen.getByRole('button', { name: 'Update now' }));
    expect(await screen.findByText(/Uninstall once/)).toBeInTheDocument();
  });

  it('stays hidden for a version the user dismissed but returns for a newer one', async () => {
    native.checkForUpdate.mockResolvedValue(available);
    const first = render(<AppUpdateBanner />);
    fireEvent.click(await screen.findByLabelText('Dismiss'));
    first.unmount();
    const second = render(<AppUpdateBanner />);
    await waitFor(() => expect(native.checkForUpdate).toHaveBeenCalledTimes(2));
    expect(second.container).toBeEmptyDOMElement();
    native.checkForUpdate.mockResolvedValue({ ...available, latestVersionCode: 10, latestVersionName: '1.0.10' });
    second.unmount();
    render(<AppUpdateBanner />);
    expect(await screen.findByText(/MoTech Energy 1\.0\.10/)).toBeInTheDocument();
  });
});
