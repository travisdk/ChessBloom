import { useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useApp } from './app';

/** Switches the window between full screen and a normal window. Only in the desktop app. F11 does the same. */
export function FullscreenButton() {
  const { t } = useApp();
  const [full, setFull] = useState(true);

  useEffect(() => {
    const win = getCurrentWindow();
    let alive = true;
    const read = () => void win.isFullscreen().then((f) => alive && setFull(f));
    read();
    const toggle = (e: KeyboardEvent) => {
      if (e.key !== 'F11') return;
      e.preventDefault();
      void win.isFullscreen().then((f) => win.setFullscreen(!f)).then(read);
    };
    window.addEventListener('keydown', toggle);
    return () => {
      alive = false;
      window.removeEventListener('keydown', toggle);
    };
  }, []);

  const label = full ? t('leaveFullscreen') : t('enterFullscreen');
  const toggle = async () => {
    const win = getCurrentWindow();
    await win.setFullscreen(!full);
    setFull(await win.isFullscreen());
  };
  return (
    <button className="btn ghost icon-btn" onClick={() => void toggle()} aria-label={label} title={label} aria-pressed={full} data-testid="toggle-fullscreen">
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {full ? <path d="M9 3v4a2 2 0 0 1-2 2H3M15 3v4a2 2 0 0 0 2 2h4M9 21v-4a2 2 0 0 0-2-2H3M15 21v-4a2 2 0 0 1 2-2h4" /> : <path d="M3 9V5a2 2 0 0 1 2-2h4M21 9V5a2 2 0 0 0-2-2h-4M3 15v4a2 2 0 0 0 2 2h4M21 15v4a2 2 0 0 1-2 2h-4" />}
      </svg>
    </button>
  );
}
