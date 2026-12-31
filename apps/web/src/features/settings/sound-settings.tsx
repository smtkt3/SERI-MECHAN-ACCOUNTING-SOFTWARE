'use client';

import { Clock3, Play, RotateCcw, Volume2, VolumeX } from 'lucide-react';
import { Button } from '@erp/ui/button';
import { Panel } from '@/shared/ui';
import {
  changeSounds,
  cueKeys,
  cues,
  defaultSounds,
  groupKeys,
  muted,
  previewSound,
  soundGroups,
} from '@/shared/sound-feedback';
import { useSounds } from '@/shared/use-sounds';
import styles from './sound-settings.module.css';

export function SoundSettings() {
  const { prefs, temporary, unavailable } = useSounds();
  const quiet = prefs.quietUntil > Date.now();
  const silent = muted(prefs);
  const Volume = silent ? VolumeX : Volume2;
  return (
    <div className="stack">
      <Panel title="Sound preferences">
        <div className={'panel-body ' + (styles.controls ?? '')}>
          <label className={styles.toggle}>
            <Volume size={17} aria-hidden="true" />
            <span>Sound feedback</span>
            <input
              type="checkbox"
              role="switch"
              checked={prefs.enabled}
              onChange={(e) => {
                changeSounds({
                  enabled: e.target.checked,
                  quietUntil: 0,
                  volume: prefs.volume || defaultSounds.volume,
                });
              }}
            />
          </label>
          <label className={styles.slider}>
            Volume
            <input
              type="range"
              min="0"
              max="100"
              aria-label="Sound volume"
              aria-valuetext={String(prefs.volume) + '%'}
              value={prefs.volume}
              onChange={(e) => {
                changeSounds({ volume: e.target.valueAsNumber });
              }}
            />
            <span>{prefs.volume}%</span>
          </label>
          <Button
            type="button"
            variant="outline"
            aria-pressed={quiet}
            disabled={!prefs.enabled}
            onClick={() => {
              changeSounds({ quietUntil: quiet ? 0 : Date.now() + 3600000 });
            }}
          >
            <Clock3 size={15} />
            {quiet ? 'End quiet mode' : 'Mute for 1 hour'}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              changeSounds(defaultSounds);
            }}
          >
            <RotateCcw size={15} /> Restore defaults
          </Button>
        </div>
        <div className={styles.note} role="status">
          {unavailable ? 'Sound unavailable. Check your browser audio permissions. ' : ''}
          {temporary
            ? 'Storage is unavailable. Changes last for this session only. '
            : 'Saved automatically for your account and company on this browser. '}
          {quiet
            ? 'Quiet until ' +
              new Date(prefs.quietUntil).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              }) +
              '.'
            : silent
              ? 'Sound is muted.'
              : 'Preview any tone without changing your preferences.'}
        </div>
      </Panel>
      <div className={styles.groups}>
        {groupKeys.map((group) => {
          const members = cueKeys.filter((key) => cues[key][1] === group);
          const count = members.filter((k) => !prefs.disabled.includes(k)).length;
          const all = count === members.length;
          return (
            <section
              key={group}
              className={'panel ' + (styles.group ?? '')}
              aria-label={soundGroups[group]}
            >
              <div className={styles.heading}>
                <h2>{soundGroups[group]}</h2>
                <span>
                  {count}/{members.length}
                </span>
                <button
                  type="button"
                  className="text-link"
                  aria-label={(all ? 'Mute ' : 'Enable ') + soundGroups[group]}
                  onClick={() => {
                    changeSounds({
                      disabled: all
                        ? [...prefs.disabled, ...members]
                        : prefs.disabled.filter((k) => !members.includes(k)),
                    });
                  }}
                >
                  {all ? 'Mute all' : 'Enable all'}
                </button>
              </div>
              {members.map((key) => {
                const label = cues[key][0];
                return (
                  <div key={key} className={styles.row}>
                    <label>
                      <input
                        type="checkbox"
                        checked={!prefs.disabled.includes(key)}
                        onChange={(e) => {
                          changeSounds({
                            disabled: e.target.checked
                              ? prefs.disabled.filter((k) => k !== key)
                              : [...prefs.disabled, key],
                          });
                        }}
                      />
                      {label}
                    </label>
                    <button
                      type="button"
                      className={styles.preview}
                      disabled={silent}
                      aria-label={'Preview ' + label}
                      title={'Preview ' + label}
                      onClick={() => {
                        previewSound(key);
                      }}
                    >
                      <Play size={13} aria-hidden="true" /> Preview
                    </button>
                  </div>
                );
              })}
            </section>
          );
        })}
      </div>
    </div>
  );
}
