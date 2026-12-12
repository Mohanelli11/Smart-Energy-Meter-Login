import { useEffect, useState } from 'react';
import { BrowserRouter } from 'react-router-dom';
import { OfflineGate } from './components/OfflineGate';
import { AuthProvider } from './features/authentication';
import { AppRoutes } from './routes';

export function App() {
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Block all access while offline
  if (!isOnline) {
    return <OfflineGate />;
  }

  return (
    <BrowserRouter>
      <AuthProvider>
        <AppRoutes />
      </AuthProvider>
    </BrowserRouter>
  );
}
