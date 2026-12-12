import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {AudioPreviewProvider} from './context/AudioPreviewContext.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <AudioPreviewProvider>
    <App />
  </AudioPreviewProvider>
);
