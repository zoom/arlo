import React from 'react';
import Button from '../ui/Button';

/**
 * What an owner can ask Arlo, shown while there are no notes yet: three
 * fixed requests of this app. Pressing one puts its words into the Ask box
 * (`onPick(text)`); nothing is sent until the owner sends it.
 */
export const EXAMPLES = Object.freeze([
  'Summarize the meeting so far',
  'Set a five-minute timer',
  'What did we decide?',
]);

export default function TryAsking({ onPick }) {
  return (
    <div className="arlo-try">
      <p className="arlo-try-label">Try asking, or say it aloud after “Arlo, …”</p>
      <div className="arlo-try-list">
        {EXAMPLES.map((text) => (
          <Button key={text} type="button" variant="outline" size="sm" onClick={() => onPick(text)}>{text}</Button>
        ))}
      </div>
    </div>
  );
}
