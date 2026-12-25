import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import './styles/tokens.css';
import './styles/app.css';
import './styles/weather-detail.css';
import { queryClient } from './data';
import { App } from './App';
import { bindWardoraTheme } from './theme';

const root = document.getElementById('root')!;
const detachTheme = bindWardoraTheme(root);
if (import.meta.hot) import.meta.hot.dispose(detachTheme);
createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
