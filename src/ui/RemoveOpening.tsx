import { useState } from 'react';
import { useApp } from './app';
import { TrashIcon } from './components';

/** Removes an opening and its progress from the repertoire, after the user has confirmed it. */
export function RemoveOpening({ id, onRemoved }: { id: number; onRemoved?: () => void }) {
  const { repos, t, bump } = useApp();
  const [confirming, setConfirming] = useState(false);
  if (!confirming)
    return (
      <button className="btn ghost danger" onClick={() => setConfirming(true)} title={t('remove')} data-testid="remove-opening">
        <TrashIcon />
        {t('delete')}
      </button>
    );
  return (
    <div className="confirm">
      <span>{t('removeConfirm')}</span>
      <button
        className="btn danger"
        onClick={async () => {
          await repos.openings.remove(id);
          bump();
          onRemoved?.();
        }}
        data-testid="confirm-remove"
      >
        {t('removeYes')}
      </button>
      <button className="btn ghost" onClick={() => setConfirming(false)}>
        {t('cancel')}
      </button>
    </div>
  );
}
