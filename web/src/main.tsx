import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { Api } from './services/api';
import { createDemoProvider } from './services/demoProvider';
import type { Eip1193Provider } from './services/eip1193';
import './styles.css';

const RPC_URL = import.meta.env.VITE_RPC_URL ?? 'http://127.0.0.1:8545';
const injected = (window as unknown as { ethereum?: Eip1193Provider }).ethereum ?? null;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App api={new Api('')} providers={{ injected, demo: () => createDemoProvider(RPC_URL, 1) }} />
  </StrictMode>,
);
