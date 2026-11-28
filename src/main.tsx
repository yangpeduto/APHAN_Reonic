import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

createRoot(document.getElementById('root')!).render(<App />);

// Only the built app installs an offline shell, never the development server.
if (import.meta.env.PROD && 'serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('/sw.js').catch(() => {
    console.warn(
      'Offline-App-Hülle nicht verfügbar. Lokale Datenspeicherung bleibt getrennt davon.',
    );
  });
}
