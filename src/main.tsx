import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {AudioPreviewProvider} from './context/AudioPreviewContext.tsx';
import {I18nProvider} from './context/I18nContext.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <I18nProvider>
    <AudioPreviewProvider>
      <App />
    </AudioPreviewProvider>
  </I18nProvider>
);
