import React from 'react';
import Button from '../ui/Button';
import WhoCanAskChoice from './WhoCanAskChoice';
import ModeChoice from './ModeChoice';

/**
 * The host's first screen: one action. Nothing is requested before the click.
 * `modes`: the kinds of meeting to choose from, where the deployment offers
 * them (demo mode); `mode` is the one chosen here, sent once Arlo is in.
 */
export default function BringArloIn({
  whoCanAsk, onWhoCanAskChange, onBringIn, disabled, message,
  mode = 'general', modes = [], onModeChange = () => {}, zoomWrites = false,
}) {
  return (
    <div className="arlo-center">
      <h1 className="arlo-title" tabIndex={-1} data-arlo-focus>Bring Arlo into this meeting</h1>
      <p className="arlo-muted">
        Arlo listens through Zoom&apos;s transcript and takes notes for you. Everyone in the meeting can see that Arlo is here.
      </p>
      <Button onClick={onBringIn} disabled={disabled}>Bring Arlo into this meeting</Button>
      {message && <p className="arlo-error" role="alert">{message}</p>}
      <ModeChoice value={mode} modes={modes} onChange={onModeChange} zoomWrites={zoomWrites} />
      <WhoCanAskChoice value={whoCanAsk} onChange={onWhoCanAskChange} />
    </div>
  );
}
