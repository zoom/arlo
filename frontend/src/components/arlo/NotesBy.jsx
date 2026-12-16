import React from 'react';
import { useNotesProvider } from '../../contexts/ServerSettingsContext';

/**
 * One quiet line under notes that Zoom AI Services wrote: on a deployment
 * that has them (the server's settings: `features.ai.provider` is 'zoom'),
 * unless these notes say the other writer wrote them (`by` is 'openrouter':
 * an owner chose so for the meeting). Fixed words, no link. On any other
 * deployment nothing is rendered, whatever the notes say.
 */
export default function NotesBy({ by = null }) {
  if (useNotesProvider() !== 'zoom' || by === 'openrouter') return null;
  return <p className="arlo-muted arlo-notes-by">Notes by Zoom AI Services</p>;
}
