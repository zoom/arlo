import { useSyncExternalStore } from 'react';
import { MODE_ID } from './modes';

/**
 * The kind of meeting (a mode's id) last chosen on this device, so the next
 * meeting starts with it. An id only: nothing of a meeting. A value that is
 * not shaped like an id reads as none, and storage that fails is no storage.
 */
const KEY = 'arlo-mode';
const listeners = new Set();

export function savedMode() {
  try {
    const value = localStorage.getItem(KEY);
    return typeof value === 'string' && MODE_ID.test(value) ? value : null;
  } catch {
    return null;
  }
}

export function rememberMode(id) {
  if (typeof id !== 'string' || !MODE_ID.test(id)) return;
  try {
    localStorage.setItem(KEY, id);
  } catch {
    // Not remembered: the next meeting starts as a general one
  }
  listeners.forEach((listener) => listener());
}

const subscribe = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The saved choice, read again whenever one is remembered anywhere in the panel. */
export const useSavedMode = () => useSyncExternalStore(subscribe, savedMode, () => null);
