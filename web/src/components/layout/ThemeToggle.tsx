import { useStore } from 'zustand';
import { Moon, Sun } from 'lucide-react';
import { setTheme, themeStore } from '../../core/theme';
import { useLabels } from '../../lib/useLabels';
import { Button } from '../ui/button';

export function ThemeToggle() {
  const t = useLabels();
  const theme = useStore(themeStore, (state) => state.theme);
  return (
    <Button
      size="icon"
      variant="ghost"
      aria-label={theme === 'dark' ? t.themeLight : t.themeDark}
      title={theme === 'dark' ? t.themeLight : t.themeDark}
      onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
    >
      {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
    </Button>
  );
}
