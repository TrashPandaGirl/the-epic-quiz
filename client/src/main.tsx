import { createRoot } from 'react-dom/client';
import '@fontsource-variable/anybody/wdth.css';
import '@fontsource-variable/anybody/wdth-italic.css';
import './styles.css';
import { Tv } from './tv/Tv.tsx';
import { Play } from './play/Play.tsx';
import { Host } from './host/Host.tsx';
import { Landing } from './ui/Landing.tsx';

const route = location.pathname.replace(/\/+$/, '') || '/';
const App = route === '/tv' ? Tv : route === '/host' ? Host : route === '/play' ? Play : Landing;
document.body.dataset.route = route.slice(1) || 'home';
createRoot(document.getElementById('root')!).render(<App />);
