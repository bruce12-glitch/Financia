import {createRoot} from 'react-dom/client';
import {QueryClientProvider} from '@tanstack/react-query';
import App from './App.tsx';
import './index.css';
import {FirebaseAuthProvider} from './context/FirebaseAuthContext';
import {financiaQueryClient} from './lib/queryClient';
import {installThirdPartyExtensionErrorGuard} from './utils/extensionErrorGuard';

installThirdPartyExtensionErrorGuard();

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={financiaQueryClient}>
    <FirebaseAuthProvider>
      <App />
    </FirebaseAuthProvider>
  </QueryClientProvider>
);
