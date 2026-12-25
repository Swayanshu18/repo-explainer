import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AiConnect } from '@tensorpass/aiconnect';
import { AiConnectProvider } from '@tensorpass/aiconnect-react';
import '@tensorpass/aiconnect-react/styles.css';
import './styles.css';
import { App } from './App.tsx';

// The site key turns on a few free answers for visitors without AI Wallet. The chat works without it for visitors
// whose AI Wallet holds an account.
const siteKey = import.meta.env.VITE_TENSORPASS_SITE_KEY || undefined;
const client = new AiConnect(siteKey ? { siteKey } : {});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AiConnectProvider client={client} locale="en">
      <App />
    </AiConnectProvider>
  </StrictMode>,
);
