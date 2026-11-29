import { useCallback, useState } from 'react';

/**
 * Design exploration switch (A, B, C or the current look). Only sets `data-design` on the app
 * root; every visual change lives in `designDirections.css`. Remembered in localStorage,
 * `?design=a|b|c|current` in the URL wins.
 */
export type DesignDirection = 'a' | 'b' | 'c' | 'current';

export const DESIGN_DIRECTIONS: { id: DesignDirection; label: string; title: string }[] = [
  { id: 'a', label: 'A', title: 'Design A · Reonic-nah' },
  { id: 'b', label: 'B', title: 'Design B · Edel monochrom' },
  { id: 'c', label: 'C', title: 'Design C · Werkzeug' },
  { id: 'current', label: 'Aktuell', title: 'Aktuelles Design' },
];

const STORAGE_KEY = 'aphan.designDirection';

function parse(raw: string | null | undefined): DesignDirection | null {
  const v = raw?.trim().toLowerCase();
  if (v === 'a' || v === 'b' || v === 'c') return v;
  if (v === 'current' || v === 'aktuell') return 'current';
  return null;
}

function detectInitial(): DesignDirection {
  try {
    const fromUrl = parse(new URLSearchParams(window.location.search).get('design'));
    if (fromUrl) return fromUrl;
    return parse(window.localStorage.getItem(STORAGE_KEY)) ?? 'current';
  } catch {
    return 'current';
  }
}

export function useDesignDirection(): [DesignDirection, (next: DesignDirection) => void] {
  const [design, setDesign] = useState<DesignDirection>(detectInitial);
  const choose = useCallback((next: DesignDirection) => {
    setDesign(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
      const url = new URL(window.location.href);
      if (url.searchParams.has('design')) {
        url.searchParams.set('design', next);
        window.history.replaceState({}, '', url);
      }
    } catch {
      /* storage blocked: the choice lasts for this session only */
    }
  }, []);
  return [design, choose];
}
