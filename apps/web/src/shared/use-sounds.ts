'use client';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { listenSounds, playFeedback, soundServerState, soundState } from './sound-feedback';

export function useSounds() {
  return useSyncExternalStore(listenSounds, soundState, soundServerState);
}

// Background queries establish a silent baseline. Errors never reset the count to zero.
export function useInboxSound(count: number | undefined) {
  const previous = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (count === undefined) return;
    if (previous.current !== undefined && count > previous.current) playFeedback('notification');
    previous.current = count;
  }, [count]);
}
