import React, { useCallback, useEffect, useId, useState } from 'react';
import { Outlet, useNavigate, useLocation } from 'react-router-dom';
import { ArrowLeft, Settings } from 'lucide-react';
import { useArlo } from '../contexts/ArloContext';
import { useMeeting } from '../contexts/MeetingContext';
import { useZoomSdk } from '../contexts/ZoomSdkContext';
import { useSharedIssue } from '../contexts/SharedIssueContext';
import { useServerSettings } from '../contexts/ServerSettingsContext';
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
  const { inCollaborate, runningContext } = useZoomSdk();
  const { meetingId } = useMeeting();
  const { shownIssue } = useSharedIssue();
  const shared = inCollaborate === true || shownIssue !== null;

  // The meeting's own screen is where the app starts in a meeting: it has the
  // logo, not a back arrow. Back is for the pages under it (record, Settings)
  const onMeetingScreen = /^\/meeting\/[^/]+$/.test(location.pathname);
  const showBack = location.pathname !== '/home' && location.pathname !== '/' && !onMeetingScreen;

  // In demo mode the logo on the home page and the meeting's screen switches
  // the experience (the kind of meeting Arlo is set up for): it opens the
  // choices under the header. Where the deployment offers none, the logo goes
  // home as it always did, except on the meeting's screen in demo mode: Home
  // has nothing there and leads straight back (views/HomeView.jsx `DemoHome`),
  // so the logo is a picture there and no button. With demo mode off Home is
  // the dashboard, and the logo is the way to it from the meeting's screen
  const { demoMode } = useServerSettings();
  const experience = useExperience();
  const { addToast } = useToast();
  const [switching, setSwitching] = useState(false);
  const [savingExperience, setSavingExperience] = useState(false);
  const switcherId = useId();
  const canSwitch = experience.modes.length > 0;
  // Where pressing the logo would do nothing it is a picture, not a button
  const logoIsStill = !canSwitch && onMeetingScreen && demoMode;
  const handleLogoClick = useCallback(() => {
    if (canSwitch) setSwitching((was) => !was);
    else navigate('/home');
  }, [canSwitch, navigate]);
  // Closed when the page changes (another meeting's screen is another page)
  useEffect(() => { setSwitching(false); }, [location.pathname]);
  // And when the view goes on everyone's screen: it is not open again when that ends
  useEffect(() => { if (shared) setSwitching(false); }, [shared]);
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
    // The notes of the meeting that just ended are still held: back is those notes
    if (afterNotesMeetingId !== null) {
      navigate(`/meeting/${encodeURIComponent(afterNotesMeetingId)}`);
      return;
    }
    // Otherwise use browser history
    if (window.history.length > 1) {
      navigate(-1);
      return;
    }
    // No page to go back to. Inside a meeting in demo mode Home would only lead
    // on to the meeting's screen (views/HomeView.jsx `DemoHome`): go there at once
    if (demoMode && runningContext === 'inMeeting' && meetingId) {
      navigate(`/meeting/${encodeURIComponent(meetingId)}`);
    } else {
      navigate('/home');
    }
  }, [navigate, location.pathname, afterNotesMeetingId, demoMode, runningContext, meetingId]);

  return (
    <div className="app-shell">
      {!shared && (
      <header className="app-header">
        <div className="header-left">
          {showBack ? (
            <Button variant="ghost" size="icon" onClick={handleBack} aria-label="Back">
              <ArrowLeft size={16} />
            </Button>
          ) : logoIsStill ? (
            <div className="header-logo">
              <ArloLogo size={20} mode={experience.current} />
            </div>
          ) : (
            <button
              className="header-brand"
              onClick={handleLogoClick}
              {...(canSwitch
                ? { title: 'Switch experience', 'aria-label': 'Switch experience', 'aria-expanded': switching, 'aria-controls': switcherId }
                : { 'aria-label': 'Arlo' })}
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
