import React from 'react';
import { useConnectors } from '../contexts/ConnectorsContext';
import { useZoomSdk } from '../contexts/ZoomSdkContext';
import { useToast } from '../contexts/ToastContext';
import { openZoomDocsAccess } from '../lib/zoomDocs';
import Button from './ui/Button';

/**
 * Settings → Connectors → Zoom Docs: whether Arlo may save notes to this
 * person's Zoom Docs, and the one action when it may not. There is no
 * account to connect: Arlo uses the Zoom sign-in the person already has, and
 * an earlier sign-in lacks the permission to create documents.
 *
 * "Add access in your browser" sends the system browser to the server's web
 * sign-in (lib/zoomDocs.js), where Zoom asks for what the app needs now.
 * Nothing is waited for and nothing is polled: the row says "Then reopen
 * Arlo.", and the next time the panel opens the server knows.
 *
 * The same row says whether Arlo may look up this person's past Zoom
 * meetings (`zoom.meetings`): another permission of the same sign-in, added
 * by the same button.
 *
 * Renders nothing unless the deployment has Zoom Docs on.
 */
export default function ZoomDocsConnector() {
  const { zoom } = useConnectors();
  const { zoomSdk, isTestMode } = useZoomSdk();
  const { addToast } = useToast();
  if (zoom?.available !== true) return null;

  const addAccess = async () => {
    const went = await openZoomDocsAccess({ zoomSdk, inZoom: !isTestMode });
    if (went === 'refused') addToast('Zoom could not open the browser.', 'error');
  };

  return (
    <div className="settings-connector-row">
      <div className="settings-toggle-text">
        <p className="text-sans font-medium">Zoom Docs</p>
        <p className="text-sans text-sm text-muted" role="status">
          {zoom.docs ? 'Arlo can save notes to your Zoom Docs.' : 'Arlo doesn\'t have access to your Zoom Docs yet.'}
        </p>
        {/* The same Zoom sign-in, another permission: looking up this person's past meetings */}
        <p className="text-sans text-sm text-muted" role="status">
          {zoom.meetings ? 'Arlo can look up your past Zoom meetings.' : 'Arlo doesn\'t have access to your past Zoom meetings yet.'}
        </p>
      </div>
      {(!zoom.docs || !zoom.meetings) && (
        <div className="settings-connector-confirm">
          <Button variant="outline" size="sm" onClick={addAccess}>Add access in your browser</Button>
          <span className="text-sans text-sm text-muted">Then reopen Arlo.</span>
        </div>
      )}
    </div>
  );
}
