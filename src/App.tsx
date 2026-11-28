import { useState } from 'react';
import {
  AphanFieldStudio,
  type StudioThemeVariant,
} from './components/ui-brainstorming/AphanFieldStudio';

function detectInitialUiMode(): StudioThemeVariant {
  const params = new URLSearchParams(window.location.search);
  const raw = params.get('ui');
  if (raw === 'mono-light' || raw === 'light' || raw === 'weiss') return 'mono-light';
  return 'mono-dark';
}

export default function App() {
  const [uiMode, setUiMode] = useState<StudioThemeVariant>(detectInitialUiMode);

  function switchUiMode(next: StudioThemeVariant | 'classic') {
    const resolved: StudioThemeVariant = next === 'mono-light' ? 'mono-light' : 'mono-dark';
    setUiMode(resolved);
    const url = new URL(window.location.href);
    if (resolved === 'mono-dark') {
      url.searchParams.delete('ui');
    } else {
      url.searchParams.set('ui', resolved);
    }
    window.history.replaceState({}, '', url);
  }

  return <AphanFieldStudio variant={uiMode} onSwitchVariant={switchUiMode} />;
}
