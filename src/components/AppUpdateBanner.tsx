import { useCallback, useEffect, useState } from 'react';
import { DownloadIcon, XIcon } from 'lucide-react';
import { canSelfUpdate, checkForUpdate, describeUpdateError, installUpdate, onDownloadProgress, type UpdateCheck } from '../native/appUpdate';

const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
const DISMISS_KEY = 'motech_update_dismissed';

const readDismissed = (): number => {
  try {
    return Number(localStorage.getItem(DISMISS_KEY)) || 0;
  } catch {
    return 0;
  }
};

/**
 * Shown only inside the Android app. When a newer version has been published it offers to download and install
 * it in place (no uninstall needed, because updates are signed with the same key and a higher version number).
 */
export function AppUpdateBanner() {
  const [update, setUpdate] = useState<UpdateCheck | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [message, setMessage] = useState('');

  const check = useCallback(async () => {
    try {
      const r = await checkForUpdate();
      setUpdate(r.updateAvailable && (r.latestVersionCode ?? 0) > readDismissed() ? r : null);
    } catch {
      /* offline or GitHub unreachable: try again later, never bother the user */
    }
  }, []);

  useEffect(() => {
    if (!canSelfUpdate()) return;
    void check();
    const timer = setInterval(() => void check(), CHECK_EVERY_MS);
    return () => clearInterval(timer);
  }, [check]);

  if (!update) return null;

  const start = async () => {
    setMessage('');
    setProgress(0);
    const handle = await onDownloadProgress(setProgress).catch(() => null);
    try {
      await installUpdate();
      setMessage('Update downloaded. Confirm the install in the Android screen that opened.');
    } catch (err) {
      setMessage(describeUpdateError(err));
    } finally {
      setProgress(null);
      void handle?.remove();
    }
  };

  const dismiss = () => {
    try {
      localStorage.setItem(DISMISS_KEY, String(update.latestVersionCode ?? 0));
    } catch {
      /* ignore */
    }
    setUpdate(null);
  };

  const mb = update.sizeBytes ? ` (${(update.sizeBytes / 1048576).toFixed(1)} MB)` : '';
  return (
    <div className="flex flex-wrap items-center gap-3 border-b border-blue-200 bg-blue-50 px-4 py-2 text-blue-900" role="status">
      <DownloadIcon className="h-5 w-5 shrink-0" />
      <span className="min-w-[12rem] flex-1 text-sm">
        <strong>Update available:</strong> MoTech Energy {update.latestVersionName}{mb}. You have {update.installedVersionName}.
        {message && <span className="mt-0.5 block text-xs text-blue-800">{message}</span>}
      </span>
      <button
        onClick={() => void start()}
        disabled={progress !== null}
        className="min-h-[40px] rounded-md bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 disabled:bg-gray-400">
        {progress !== null ? `Downloading ${progress}%` : 'Update now'}
      </button>
      <button onClick={dismiss} aria-label="Dismiss" className="min-h-[40px] min-w-[40px] rounded-full text-blue-800 hover:bg-blue-100">
        <XIcon className="mx-auto h-4 w-4" />
      </button>
    </div>
  );
}
