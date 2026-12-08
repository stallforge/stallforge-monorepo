import { createRoot } from 'react-dom/client';
import { App } from './app.tsx';
import { applyLocale, bootstrapI18n } from './i18n/index.ts';
import './styles/app.css';

applyLocale(document.documentElement, document.documentElement.lang || 'en');
const root = document.getElementById('root');
if (root === null) throw new Error('The admin page has no #root element.');

void bootstrapI18n(null).then(() => {
  createRoot(root).render(<App />);
});
