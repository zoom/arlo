import React, { useCallback, useEffect, useId, useState } from 'react';
import { Outlet, useNavigate, useLocation } from 'react-router-dom';
import { ArrowLeft, Settings } from 'lucide-react';
import { useArlo } from '../contexts/ArloContext';
import { useZoomSdk } from '../contexts/ZoomSdkContext';
import { useSharedIssue } from '../contexts/SharedIssueContext';
import ArloLogo from './ArloLogo';
import Button from './ui/Button';
import LiveMeetingBanner from './LiveMeetingBanner';
import ApprovalHost from './arlo/ApprovalHost';
import UnsureNotice from './arlo/UnsureNotice';
import ModeChoice from './arlo/ModeChoice';
import useExperience from '../hooks/useExperience';
import { useToast } from '../contexts/ToastContext';
import './AppShell.css';

export default function AppShell() {
  const navigate = useNavigate();
  const location = useLocation();
  const { afterNotesMeetingId } = useArlo();
  // The owner's view is on everyone's screen (Zoom's Collaborate mode): nothing
  // here leads away from the meeting's screen. CollaborateGuard holds the routes
  // The same while an owner shows a GitHub issue to the meeting (Zoom shares this view)
  const { inCollaborate } = useZoomSdk();
  const { shownIssue } = useSharedIssue();
  const shared = inCollaborate === true || shownIssue !== null;

  // Show back arrow on sub-pages (not /home)
  const showBack = location.pathname !== '/home' && location.pathname !== '/';

  // In demo mode the logo on the home page switches the experience (the kind
  // of meeting Arlo is set up for): it opens the choices under the header.
  // Where the deployment offers none, the logo goes home as it always did
  const experience = useExperience();
  const { addToast } = useToast();
  const [switching, setSwitching] = useState(false);
  const [savingExperience, setSavingExperience] = useState(false);
  const switcherId = useId();
  const canSwitch = experience.modes.length > 0;
  const handleLogoClick = useCallback(() => {
    if (canSwitch) setSwitching((was) => !was);
    else navigate('/home');
  }, [canSwitch, navigate]);
  // Closed when the page changes: it belongs to the home page's header
  useEffect(() => { setSwitching(false); }, [location.pathname]);
  const chooseExperience = async (id) => {
    if (savingExperience) return;
    setSavingExperience(true);
    try {
      const taken = await experience.choose(id);
      if (taken) setSwitching(false);
      else addToast('Couldn\'t switch the experience. Try again.', 'error');
    } finally {
      setSavingExperience(false);
    }
  };

  const handleBack = useCallback(() => {
    // From the meeting record, back is the meeting screen
    const subPage = location.pathname.match(/^(\/meeting\/[^/]+)\/(record)$/);
    if (subPage) {
      navigate(subPage[1]);
      return;
    }
    // From the meeting view, back goes home (history may be empty inside Zoom)
    if (location.pathname === '/meeting' || location.pathname.startsWith('/meeting/')) {
      navigate('/home');
      return;
    }
    // The notes of the meeting that just ended are still held: back is those notes
    if (afterNotesMeetingId !== null) {
      navigate(`/meeting/${encodeURIComponent(afterNotesMeetingId)}`);
      return;
    }
    // Otherwise use browser history
    if (window.history.length > 1) {
      navigate(-1);
    } else {
      navigate('/home');
    }
  }, [navigate, location.pathname, afterNotesMeetingId]);

  return (
    <div className="app-shell">
      {!shared && (
      <header className="app-header">
        <div className="header-left">
          {showBack ? (
            <Button variant="ghost" size="icon" onClick={handleBack} aria-label="Back">
              <ArrowLeft size={16} />
            </Button>
          ) : (
            <button
              className="header-brand"
              onClick={handleLogoClick}
              title="Switch experience"
              {...(canSwitch && { 'aria-label': 'Switch experience', 'aria-expanded': switching, 'aria-controls': switcherId })}
            >
              <ArloLogo size={20} mode={experience.current} />
            </button>
          )}
        </div>

        <div className="header-right">
          <Button variant="ghost" size="icon" aria-label="Settings" onClick={() => navigate('/settings')}>
            <Settings size={16} />
          </Button>
        </div>
      </header>
      )}

      {!shared && !showBack && canSwitch && switching && (
        <div className="experience-switcher" id={switcherId}>
          <ModeChoice
            label="Experience"
            value={experience.current}
            modes={experience.modes}
            disabled={savingExperience}
            onChange={chooseExperience}
          />
        </div>
      )}

      {!shared && <LiveMeetingBanner />}

      <main className="app-main">
        <Outlet />
      </main>

      {/* A request for the owner's approval, over whatever screen they are on */}
      <ApprovalHost />
      {/* A request said aloud that Arlo could do nothing with: a short notice for the owner */}
      <UnsureNotice />
    </div>
  );
}
