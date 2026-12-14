import { createRoot } from 'react-dom/client';
import { initLocale } from './core/i18n';
import { initTheme } from './core/theme';
import { App } from './app/App';
import './styles/main.css';

// 主题与语言必须在首帧前落到 DOM 上：晚一帧就会闪一下默认暗色，
// 移动端还会因为 <html lang> 未定而用错断行规则。
initTheme();
initLocale();

const container = document.getElementById('app');
if (!container) throw new Error('#app container is missing');

createRoot(container).render(<App />);
