import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import { LanguageProvider } from './context/LanguageContext.tsx';
import { EventCardProvider } from './context/EventCardContext.tsx';
import './index.css';

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  let refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || refreshing) return;
    try {
      if (sessionStorage.getItem('ec_sw_reloaded_once') === '1') return;
      sessionStorage.setItem('ec_sw_reloaded_once', '1');
    } catch {}
    refreshing = true;
    window.location.reload();
  });
  registerSW({
    immediate: true,
    onRegisteredSW(_swUrl, registration) {
      if (registration) {
        registration.update().catch(() => {});
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            registration.update().catch(() => {});
          }
        });
      }
    },
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LanguageProvider>
      <EventCardProvider>
        <App />
      </EventCardProvider>
    </LanguageProvider>
  </StrictMode>,
);
