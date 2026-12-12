import { DownloadIcon, XIcon } from 'lucide-react';
import { APP_DOWNLOADS } from '../native/platform';

/** Pop-up shown right after a successful sign-in on the web dashboard. */
export function AppDownloadPrompt({ onClose, onMore }: { onClose: () => void; onMore: () => void }) {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const onIos = /iPhone|iPad|iPod/i.test(ua);
  return (
    <div className="fixed inset-0 z-[2000] flex items-end sm:items-center justify-center bg-black/60 p-3" role="dialog" aria-modal="true" aria-label="Download the MOTECH ENERGY app">
      <div className="relative w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
        <button onClick={onClose} aria-label="Close" className="absolute right-3 top-3 min-h-[40px] min-w-[40px] rounded-full text-gray-500 hover:bg-gray-100">
          <XIcon className="mx-auto h-5 w-5" />
        </button>
        <div className="flex items-center gap-4">
          <img src="/icon-192.png" alt="" className="h-16 w-16 rounded-2xl shadow" />
          <div>
            <h2 className="text-lg font-bold text-gray-900">Get the MOTECH ENERGY app</h2>
            <p className="text-sm text-gray-600">The full dashboard on your phone.</p>
          </div>
        </div>
        {onIos ? (
          <button onClick={onMore} className="mt-5 min-h-[48px] w-full rounded-xl bg-blue-600 font-semibold text-white hover:bg-blue-700">
            iPhone install options
          </button>
        ) : (
          <a
            href={APP_DOWNLOADS.androidApk}
            onClick={onClose}
            className="mt-5 flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-green-600 font-semibold text-white hover:bg-green-700">
            <DownloadIcon className="h-5 w-5" /> Download APK (Android)
          </a>
        )}
        <div className="mt-3 flex items-center justify-between text-sm">
          <button onClick={onMore} className="min-h-[40px] text-blue-700 hover:underline">Android &amp; iPhone details</button>
          <button onClick={onClose} className="min-h-[40px] text-gray-500 hover:underline">Maybe later</button>
        </div>
      </div>
    </div>
  );
}
