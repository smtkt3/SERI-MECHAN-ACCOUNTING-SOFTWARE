'use client';
import { useEffect, useState } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import { Button } from '@erp/ui/button';
import {
  changeSounds,
  connectSounds,
  defaultSounds,
  muted,
  playFeedback,
} from '@/shared/sound-feedback';
import { useSounds } from '@/shared/use-sounds';

export function WorkspaceSound({
  generation,
  tenantId,
  companyId,
  actorId,
  expires,
}: {
  generation: string;
  tenantId: string;
  companyId: string;
  actorId: string;
  expires?: number;
}) {
  const { prefs } = useSounds();
  const silent = muted(prefs);
  const Icon = silent ? VolumeX : Volume2;
  const label = silent ? 'Unmute sounds' : 'Mute sounds';
  useEffect(
    () => connectSounds({ generation, tenantId, companyId, actorId }),
    [generation, tenantId, companyId, actorId],
  );
  return (
    <>
      <Button
        type="button"
        className="sound-trigger"
        aria-label={label}
        title={label}
        variant="outline"
        onClick={() => {
          changeSounds({
            enabled: silent,
            quietUntil: 0,
            volume: prefs.volume || defaultSounds.volume,
          });
        }}
      >
        <Icon size={17} aria-hidden="true" />
      </Button>
      {expires && <SessionWarning key={generation} end={expires} />}
    </>
  );
}
function SessionWarning({ end }: { end: number }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    let timeout: number;
    function schedule() {
      const remaining = end - Date.now();
      if (remaining <= 0) return;
      if (remaining > 120000) {
        timeout = window.setTimeout(schedule, Math.min(remaining - 120000, 2147483647));
        return;
      }
      setVisible(true);
      playFeedback('session');
      timeout = window.setTimeout(() => {
        setVisible(false);
      }, remaining);
    }
    schedule();
    return () => {
      window.clearTimeout(timeout);
    };
  }, [end]);
  return visible ? (
    <span className="session-warning" role="status">
      Session ending soon. Save your work.
    </span>
  ) : null;
}
