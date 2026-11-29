import { Toaster } from 'sonner';

import { useTheme } from '../themes/ThemeContext';

export function ThemedToaster() {
  const { resolvedTheme } = useTheme();
  return <Toaster theme={resolvedTheme.mode} richColors closeButton position="bottom-right" />;
}
