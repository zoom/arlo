import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  CheckCircle2,
  XCircle,
  MessageSquare,
  ExternalLink,
  Moon,
  Sun,
  ChevronRight,
  FileText,
  Stethoscope,
  Scale,
  TrendingUp,
  Headphones,
  Terminal,
  Volume2,
  Code,
  Shield,
} from 'lucide-react';
import { useTheme } from '../contexts/ThemeContext';
import { useVertical } from '../contexts/VerticalContext';
import { useDemoData } from '../hooks/useDemoData';
import { useServerSettings, useNotesProvider } from '../contexts/ServerSettingsContext';
import { useArlo } from '../contexts/ArloContext';
import { useVoicePreference } from '../hooks/useVoicePreference';
import WhoCanAsk from '../components/arlo/WhoCanAsk';
import { useComplianceSettings } from '../hooks/useComplianceSettings';
import { useMeeting } from '../contexts/MeetingContext';
import { useZoomSdk } from '../contexts/ZoomSdkContext';
import { useAuth } from '../contexts/AuthContext';
import { useConnectors } from '../contexts/ConnectorsContext';
import GithubConnector from '../components/GithubConnector';
import ZoomDocsConnector from '../components/ZoomDocsConnector';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import Textarea from '../components/ui/Textarea';
import './SettingsView.css';

// Icon mapping for verticals
const VERTICAL_ICONS = {
  notes: FileText,
  healthcare: Stethoscope,
  legal: Scale,
  sales: TrendingUp,
  support: Headphones,
};

const DEFAULT_MESSAGES = {
  start: "I'm using a Zoom app, Arlo, to transcribe this meeting and generate a summary.",
  pause: 'Transcription paused.',
  resume: 'Transcription resumed.',
  stop: 'Transcription stopped. Transcript will be available shortly.',
  restart: 'Transcription restarted.',
};

export default function SettingsView() {
  const navigate = useNavigate();
  const { theme, toggleTheme } = useTheme();
  const { vertical } = useVertical();
  const { showDemoData, setShowDemoData, demoDataAvailable } = useDemoData();
  const { autoStartAvailable, webSearch } = useServerSettings();
  // Who writes the notes on this deployment: said only where it is Zoom AI Services
  const notesProvider = useNotesProvider();
  // On such a deployment an owner chooses for their meeting: Zoom AI Services
  // (when nobody chose) or OpenRouter. The server decides who is an owner
  const { role: arloRole, present: arloPresent, notesBy, setNotesBy, whoCanAsk, setWhoCanAsk } = useArlo();
  // "Who can ask Arlo": the owner's setting for this meeting, shown while Arlo is in it
  const [whoCanAskFailed, setWhoCanAskFailed] = useState(false);
  const saveWhoCanAsk = async (value) => {
    setWhoCanAskFailed(false);
    const saved = await setWhoCanAsk(value);
    if (!saved) setWhoCanAskFailed(true);
  };
  const mayChooseNotesWriter = notesProvider === 'zoom' && arloRole === 'owner' && arloPresent === true;
  const [notesByBusy, setNotesByBusy] = useState(false);
  const [notesByFailed, setNotesByFailed] = useState(false);
  const chooseNotesWriter = async (zoom) => {
    if (notesByBusy) return;
    setNotesByBusy(true);
    setNotesByFailed(false);
    try {
      const taken = await setNotesBy(zoom ? 'zoom' : 'openrouter');
      if (!taken) setNotesByFailed(true);
    } catch {
      setNotesByFailed(true);
    } finally {
      setNotesByBusy(false);
    }
  };
  const { complianceEnabled, setComplianceEnabled } = useComplianceSettings();
  const { meetingId, rtmsActive, rtmsLoading, startRTMSViaAPI, stopRTMSViaAPI, apiActionLoading, apiActionError } = useMeeting();
  const { runningContext } = useZoomSdk();
  // Connected accounts are a signed-in person's: a guest has none
  const { isAuthenticated } = useAuth();
  // Whether this person's own voice runs things without the approval sheet
  const voice = useVoicePreference(isAuthenticated === true);
  const { github, zoom } = useConnectors();
  const inMeeting = runningContext === 'inMeeting' && Boolean(meetingId);
  const [apiStartSuccess, setApiStartSuccess] = useState(false);
  const [autoOpen, setAutoOpen] = useState(true);
  const [autoStart, setAutoStart] = useState(true);
  const [settingsUpcoming, setSettingsUpcoming] = useState([]);
  const [testStatus, setTestStatus] = useState('idle');

  // Voice commands state
  const [showVoiceResponses, setShowVoiceResponses] = useState(true);
  const voiceResponsesMountedRef = useRef(false);

  // Developer tools state
  const [showAIPrompts, setShowAIPrompts] = useState(false);
  const showAIPromptsMountedRef = useRef(false);

  // Chat notifications state
  const [chatNotificationsEnabled, setChatNotificationsEnabled] = useState(true);
  const [notifyOnStart, setNotifyOnStart] = useState(true);
  const [notifyOnPause, setNotifyOnPause] = useState(true);
  const [notifyOnResume, setNotifyOnResume] = useState(true);
  const [notifyOnStop, setNotifyOnStop] = useState(false);
  const [notifyOnRestart, setNotifyOnRestart] = useState(false);
  const [startMessage, setStartMessage] = useState(DEFAULT_MESSAGES.start);
  const [pauseMessage, setPauseMessage] = useState(DEFAULT_MESSAGES.pause);
  const [resumeMessage, setResumeMessage] = useState(DEFAULT_MESSAGES.resume);
  const [stopMessage, setStopMessage] = useState(DEFAULT_MESSAGES.stop);
  const [restartMessage, setRestartMessage] = useState(DEFAULT_MESSAGES.restart);

  const saveTimerRef = useRef(null);
  const autoStartMountedRef = useRef(false);

  // Build chatNotices object from state
  const buildChatNotices = useCallback(() => ({
    enabled: chatNotificationsEnabled,
    events: {
      start: notifyOnStart,
      pause: notifyOnPause,
      resume: notifyOnResume,
      stop: notifyOnStop,
      restart: notifyOnRestart,
    },
    messages: {
      start: startMessage,
      pause: pauseMessage,
      resume: resumeMessage,
      stop: stopMessage,
      restart: restartMessage,
    },
  }), [chatNotificationsEnabled, notifyOnStart, notifyOnPause, notifyOnResume, notifyOnStop, notifyOnRestart, startMessage, pauseMessage, resumeMessage, stopMessage, restartMessage]);

  // Load preferences on mount
  useEffect(() => {
    // Try localStorage first for instant load
    try {
      const cached = localStorage.getItem('arlo-chat-notices');
      if (cached) {
        const notices = JSON.parse(cached);
        applyNoticesState(notices);
      }
      const cachedAutoStart = localStorage.getItem('arlo-auto-start');
      if (cachedAutoStart !== null) {
        setAutoStart(JSON.parse(cachedAutoStart));
      }
      const cachedVoiceResponses = localStorage.getItem('arlo-voice-responses');
      if (cachedVoiceResponses !== null) {
        setShowVoiceResponses(JSON.parse(cachedVoiceResponses));
      }
      const cachedShowAIPrompts = localStorage.getItem('arlo-show-ai-prompts');
      if (cachedShowAIPrompts !== null) {
        setShowAIPrompts(JSON.parse(cachedShowAIPrompts));
      }
    } catch {}

    // Then fetch from API
    fetch('/api/preferences', { credentials: 'include' })
      .then(res => res.ok ? res.json() : null)
      .then(prefs => {
        if (prefs?.chatNotices) {
          applyNoticesState(prefs.chatNotices);
          localStorage.setItem('arlo-chat-notices', JSON.stringify(prefs.chatNotices));
        }
        if (prefs?.autoStartRTMS !== undefined) {
          setAutoStart(prefs.autoStartRTMS);
          localStorage.setItem('arlo-auto-start', JSON.stringify(prefs.autoStartRTMS));
        }
        if (prefs?.showVoiceResponses !== undefined) {
          setShowVoiceResponses(prefs.showVoiceResponses);
          localStorage.setItem('arlo-voice-responses', JSON.stringify(prefs.showVoiceResponses));
        }
      })
      .catch(() => {});
  }, []);

  function applyNoticesState(notices) {
    if (notices.enabled !== undefined) setChatNotificationsEnabled(notices.enabled);
    if (notices.events) {
      if (notices.events.start !== undefined) setNotifyOnStart(notices.events.start);
      if (notices.events.pause !== undefined) setNotifyOnPause(notices.events.pause);
      if (notices.events.resume !== undefined) setNotifyOnResume(notices.events.resume);
      if (notices.events.stop !== undefined) setNotifyOnStop(notices.events.stop);
      if (notices.events.restart !== undefined) setNotifyOnRestart(notices.events.restart);
    }
    if (notices.messages) {
      if (notices.messages.start !== undefined) setStartMessage(notices.messages.start);
      if (notices.messages.pause !== undefined) setPauseMessage(notices.messages.pause);
      if (notices.messages.resume !== undefined) setResumeMessage(notices.messages.resume);
      if (notices.messages.stop !== undefined) setStopMessage(notices.messages.stop);
      if (notices.messages.restart !== undefined) setRestartMessage(notices.messages.restart);
    }
  }

  // Save chat notices on change (debounced to API, immediate to localStorage)
  useEffect(() => {
    const chatNotices = buildChatNotices();
    localStorage.setItem('arlo-chat-notices', JSON.stringify(chatNotices));

    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      fetch('/api/preferences', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ chatNotices }),
      }).catch(() => {});
    }, 1000);

    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [buildChatNotices]);

  // Save auto-start preference on change (skip initial mount)
  useEffect(() => {
    if (!autoStartMountedRef.current) {
      autoStartMountedRef.current = true;
      return;
    }
    localStorage.setItem('arlo-auto-start', JSON.stringify(autoStart));
    fetch('/api/preferences', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ autoStartRTMS: autoStart }),
    }).catch(() => {});
  }, [autoStart]);

  // Save voice responses preference on change (skip initial mount)
  useEffect(() => {
    if (!voiceResponsesMountedRef.current) {
      voiceResponsesMountedRef.current = true;
      return;
    }
    localStorage.setItem('arlo-voice-responses', JSON.stringify(showVoiceResponses));
    fetch('/api/preferences', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ showVoiceResponses }),
    }).catch(() => {});
  }, [showVoiceResponses]);

  // Save show AI prompts preference on change (skip initial mount)
  useEffect(() => {
    if (!showAIPromptsMountedRef.current) {
      showAIPromptsMountedRef.current = true;
      return;
    }
    localStorage.setItem('arlo-show-ai-prompts', JSON.stringify(showAIPrompts));
    fetch('/api/preferences', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ showAIPrompts }),
    }).catch(() => {});
  }, [showAIPrompts]);

  // Fetch upcoming meetings for auto-open section
  useEffect(() => {
    if (!autoOpen) return;
    fetch('/api/zoom-meetings', { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.meetings) {
          setSettingsUpcoming(data.meetings.slice(0, 3));
        }
      })
      .catch(() => {});
  }, [autoOpen]);

  const toggleSettingsUpcoming = async (meetingId) => {
    const meeting = settingsUpcoming.find((m) => m.id === meetingId);
    if (!meeting) return;
    const wasEnabled = meeting.autoOpenEnabled;
    setSettingsUpcoming((prev) =>
      prev.map((m) => (m.id === meetingId ? { ...m, autoOpenEnabled: !m.autoOpenEnabled } : m))
    );
    try {
      await fetch(`/api/zoom-meetings/${meetingId}/auto-open`, {
        method: wasEnabled ? 'DELETE' : 'POST',
        credentials: 'include',
      });
    } catch {
      // keep optimistic state
    }
  };

  const formatSettingsDate = (dateStr) => {
    const date = new Date(dateStr);
    return date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) +
      ' · ' + date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
  };

  const handleTestConnection = async () => {
    setTestStatus('testing');
    try {
      const response = await fetch('/api/ai/key-moment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          text: 'The team agreed to complete the database migration by Friday.',
        }),
      });
      setTestStatus(response.ok ? 'success' : 'error');
    } catch {
      setTestStatus('error');
    }
    setTimeout(() => setTestStatus('idle'), 3000);
  };

  return (
    <div className="settings-view">
      <div className="settings-header">
        <div className="settings-header-text">
          <h1 className="text-serif text-2xl">Settings</h1>
          <p className="text-sans text-sm text-muted">
            Configure Arlo&apos;s behavior and AI provider
          </p>
        </div>
        <Button variant="ghost" size="icon" onClick={toggleTheme}>
          {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
        </Button>
      </div>

      {/* Current Experience / Vertical */}
      {vertical && (
        <section className="settings-section">
          <h2 className="text-serif text-xl">Current Experience</h2>
          <Card>
            <div className="settings-card-inner">
              <div className="settings-vertical-current">
                <div className="settings-vertical-info">
                  {(() => {
                    const Icon = VERTICAL_ICONS[vertical.id];
                    return (
                      <div
                        className="settings-vertical-icon"
                        style={{ '--vertical-color': vertical.accentColor }}
                      >
                        <Icon size={20} />
                      </div>
                    );
                  })()}
                  <div>
                    <p className="text-sans font-medium">{vertical.name}</p>
                    <p className="text-sans text-sm text-muted">{vertical.tagline}</p>
                  </div>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => navigate('/select-vertical')}
                >
                  Switch
                  <ChevronRight size={14} />
                </Button>
              </div>
            </div>
          </Card>
        </section>
      )}

      {/* Demo Mode: sample data exists only when the deployment runs in demo mode */}
      {demoDataAvailable && (
      <section className="settings-section">
        <h2 className="text-serif text-xl">Demo Mode</h2>
        <Card>
          <div className="settings-card-inner">
            <div className="settings-toggle-row">
              <div className="settings-toggle-text">
                <label className="text-sans font-medium" htmlFor="demo-data">
                  Show sample data
                </label>
                <p className="text-sans text-sm text-muted">
                  Display example data throughout the app to demonstrate features.
                  Turn off to only see real data from your meetings.
                </p>
              </div>
              <label className="settings-toggle">
                <input
                  type="checkbox"
                  id="demo-data"
                  checked={showDemoData}
                  onChange={(e) => setShowDemoData(e.target.checked)}
                />
                <span className="settings-toggle-track" />
                <span className="settings-toggle-thumb" />
              </label>
            </div>
          </div>
        </Card>
      </section>
      )}

      {/* Connectors: accounts Arlo acts with as this person */}
      {isAuthenticated && github && (
        <section className="settings-section">
          <h2 className="text-serif text-xl">Connectors</h2>
          <Card>
            <div className="settings-card-inner">
              <GithubConnector />
              {/* Only on a deployment that lets Arlo save notes to Zoom Docs */}
              {zoom?.available === true && (
                <>
                  <hr className="settings-separator" />
                  <ZoomDocsConnector />
                </>
              )}
            </div>
          </Card>
        </section>
      )}

      {/* Transcription Preferences */}
      <section className="settings-section">
        <h2 className="text-serif text-xl">Transcription Preferences</h2>
        <Card>
          <div className="settings-card-inner">
            <div className="settings-toggle-row">
              <div className="settings-toggle-text">
                <label className="text-sans font-medium" htmlFor="auto-open">
                  Auto-open in meetings
                </label>
                <p className="text-sans text-sm text-muted">
                  Automatically open Arlo when your Zoom meetings start
                </p>
              </div>
              <label className="settings-toggle">
                <input
                  type="checkbox"
                  id="auto-open"
                  checked={autoOpen}
                  onChange={(e) => setAutoOpen(e.target.checked)}
                />
                <span className="settings-toggle-track" />
                <span className="settings-toggle-thumb" />
              </label>
            </div>

            {autoOpen && (
              <div className="settings-auto-open-expand">
                <p className="text-sans text-sm text-muted">
                  Arlo will automatically open when your meetings start. You can choose which meetings below.
                </p>

                <div className="settings-upcoming-list">
                  {settingsUpcoming.map((meeting) => (
                    <div key={meeting.id} className="settings-upcoming-row">
                      <div className="settings-upcoming-info">
                        <p className="text-sans text-sm font-medium">{meeting.title}</p>
                        <p className="text-sans text-xs text-muted">
                          {formatSettingsDate(meeting.date)}
                        </p>
                      </div>
                      <label className="settings-toggle settings-toggle-sm">
                        <input
                          type="checkbox"
                          checked={meeting.autoOpenEnabled}
                          onChange={() => toggleSettingsUpcoming(meeting.id)}
                        />
                        <span className="settings-toggle-track" />
                        <span className="settings-toggle-thumb" />
                      </label>
                    </div>
                  ))}
                </div>

                <button
                  onClick={() => navigate('/upcoming')}
                  className="text-sans settings-manage-link"
                >
                  Manage all meetings →
                </button>
              </div>
            )}

            {autoStartAvailable && (<>
            <hr className="settings-separator" />

            <div className="settings-toggle-row">
              <div className="settings-toggle-text">
                <label className="text-sans font-medium" htmlFor="auto-start">
                  Start transcription when you open this app
                </label>
                <p className="text-sans text-sm text-muted">
                  Transcription begins as soon as you open Arlo in a meeting.
                  If you&apos;re not the host, Arlo will request the host to allow transcription.
                </p>
                <p className="text-sans text-xs text-muted" style={{ marginTop: 4 }}>
                  With auto-open enabled, transcription starts as soon as you join.
                </p>
              </div>
              <label className="settings-toggle">
                <input
                  type="checkbox"
                  id="auto-start"
                  checked={autoStart}
                  onChange={(e) => setAutoStart(e.target.checked)}
                />
                <span className="settings-toggle-track" />
                <span className="settings-toggle-thumb" />
              </label>
            </div>
            </>)}
          </div>
        </Card>
      </section>

      {/* This meeting: who may ask Arlo, the owner's to choose while Arlo is in it */}
      {isAuthenticated && arloRole === 'owner' && arloPresent === true && (
        <section className="settings-section">
          <h2 className="text-serif text-xl">This meeting</h2>
          <Card>
            <div className="settings-card-inner">
              <WhoCanAsk value={whoCanAsk} onChange={saveWhoCanAsk} />
              {whoCanAskFailed && (
                <p className="text-sans text-sm text-muted" role="alert">Could not change who can ask. Try again.</p>
              )}
            </div>
          </Card>
        </section>
      )}

      {/* Voice: what Arlo does when it knows this person is the one speaking, or writing in the meeting chat */}
      {isAuthenticated && voice.known && (
        <section className="settings-section">
          <h2 className="text-serif text-xl">Voice</h2>
          <Card>
            <div className="settings-card-inner">
              <div className="settings-toggle-row">
                <div className="settings-toggle-text">
                  <label className="text-sans font-medium" htmlFor="act-on-voice">
                    Act on my voice without asking first
                  </label>
                  <p className="text-sans text-sm text-muted">
                    When Arlo knows it is you speaking, or you writing “Arlo, …” in the meeting chat, it answers you and runs simple requests (a timer, sharing the notes, a reaction, pausing your Arlo) without asking you first. Posting to the chat, muting, admitting, inviting and creating things always ask first.
                  </p>
                  {voice.failed && (
                    <p className="text-sans text-sm text-muted" role="alert">Could not change that. Try again.</p>
                  )}
                </div>
                <label className="settings-toggle">
                  <input
                    type="checkbox"
                    id="act-on-voice"
                    checked={voice.on}
                    disabled={voice.busy}
                    onChange={(e) => voice.set(e.target.checked)}
                  />
                  <span className="settings-toggle-track" />
                  <span className="settings-toggle-thumb" />
                </label>
              </div>
            </div>
          </Card>
        </section>
      )}

      {/* AI Configuration */}
      <section className="settings-section">
        <h2 className="text-serif text-xl">AI Configuration</h2>
        <Card>
          <div className="settings-card-inner">
            {notesProvider === 'zoom' && !mayChooseNotesWriter && (
              <p className="settings-field-help">
                Notes and summaries are written by Zoom AI Services. Questions to Arlo are answered through OpenRouter.
              </p>
            )}
            {mayChooseNotesWriter && (
              <div className="settings-toggle-row">
                <div className="settings-toggle-text">
                  <label className="text-sans font-medium" htmlFor="notes-by-zoom">
                    Notes by Zoom AI Services
                  </label>
                  <p className="text-sans text-sm text-muted">
                    For this meeting. Off: OpenRouter writes the notes and summaries, from the next update on. Questions to Arlo are answered through OpenRouter either way.
                  </p>
                  {notesByFailed && (
                    <p className="text-sans text-sm text-muted" role="alert">
                      Could not change who writes the notes. Try again.
                    </p>
                  )}
                </div>
                <label className="settings-toggle">
                  <input
                    type="checkbox"
                    id="notes-by-zoom"
                    checked={notesBy !== 'openrouter'}
                    disabled={notesByBusy}
                    onChange={(e) => chooseNotesWriter(e.target.checked)}
                  />
                  <span className="settings-toggle-track" />
                  <span className="settings-toggle-thumb" />
                </label>
              </div>
            )}
            {/* Which models run is the deployment's own setting (OPENROUTER_MODELS on the
                server): nobody chooses one here, and no request names one */}
            <p className="settings-field-help">
              Arlo&apos;s AI runs through OpenRouter. Which models it uses is set by whoever runs this deployment.
            </p>
            {/* Said only on a deployment where the model may search the web for a general question */}
            {webSearch === true && (
              <p className="settings-field-help">
                Web search is on. A general question may be sent to a search engine.
              </p>
            )}

            <div className="settings-test-row">
              <Button
                variant="outline"
                onClick={handleTestConnection}
                disabled={testStatus === 'testing'}
              >
                {testStatus === 'testing' ? 'Testing...' : 'Test Connection'}
              </Button>
              {testStatus === 'success' && (
                <span className="settings-test-success">
                  <CheckCircle2 size={16} />
                  Connection successful
                </span>
              )}
              {testStatus === 'error' && (
                <span className="settings-test-error">
                  <XCircle size={16} />
                  Connection failed
                </span>
              )}
            </div>
          </div>
        </Card>
      </section>

      {/* Chat Notifications */}
      <section className="settings-section">
        <h2 className="text-serif text-xl">Chat Notifications</h2>
        <Card>
          <div className="settings-card-inner">
            {/* Master Toggle */}
            <div className="settings-toggle-row">
              <div className="settings-toggle-text">
                <label className="text-sans font-medium" htmlFor="chat-notifications">
                  Enable Chat Notifications
                </label>
                <p className="text-sans text-sm text-muted">
                  Send automatic Zoom chat messages when transcription events occur
                </p>
              </div>
              <label className="settings-toggle">
                <input
                  type="checkbox"
                  id="chat-notifications"
                  checked={chatNotificationsEnabled}
                  onChange={(e) => setChatNotificationsEnabled(e.target.checked)}
                />
                <span className="settings-toggle-track" />
                <span className="settings-toggle-thumb" />
              </label>
            </div>

            {chatNotificationsEnabled && (
              <>
                {/* Event Toggles */}
                <hr className="settings-separator" />
                <div className="settings-event-toggles">
                  <p className="text-sans text-sm font-medium">
                    Notify when transcription:
                  </p>
                  <div className="settings-event-list">
                    <div className="settings-event-row">
                      <label className="text-sans" htmlFor="notify-on-start">Starts</label>
                      <label className="settings-toggle">
                        <input type="checkbox" id="notify-on-start" checked={notifyOnStart} onChange={(e) => setNotifyOnStart(e.target.checked)} />
                        <span className="settings-toggle-track" />
                        <span className="settings-toggle-thumb" />
                      </label>
                    </div>
                    <div className="settings-event-row">
                      <label className="text-sans" htmlFor="notify-on-pause">Pauses</label>
                      <label className="settings-toggle">
                        <input type="checkbox" id="notify-on-pause" checked={notifyOnPause} onChange={(e) => setNotifyOnPause(e.target.checked)} />
                        <span className="settings-toggle-track" />
                        <span className="settings-toggle-thumb" />
                      </label>
                    </div>
                    <div className="settings-event-row">
                      <label className="text-sans" htmlFor="notify-on-resume">Resumes</label>
                      <label className="settings-toggle">
                        <input type="checkbox" id="notify-on-resume" checked={notifyOnResume} onChange={(e) => setNotifyOnResume(e.target.checked)} />
                        <span className="settings-toggle-track" />
                        <span className="settings-toggle-thumb" />
                      </label>
                    </div>
                    <div className="settings-event-row">
                      <label className="text-sans" htmlFor="notify-on-stop">Stops</label>
                      <label className="settings-toggle">
                        <input type="checkbox" id="notify-on-stop" checked={notifyOnStop} onChange={(e) => setNotifyOnStop(e.target.checked)} />
                        <span className="settings-toggle-track" />
                        <span className="settings-toggle-thumb" />
                      </label>
                    </div>
                    <div className="settings-event-row">
                      <label className="text-sans" htmlFor="notify-on-restart">Restarts</label>
                      <label className="settings-toggle">
                        <input type="checkbox" id="notify-on-restart" checked={notifyOnRestart} onChange={(e) => setNotifyOnRestart(e.target.checked)} />
                        <span className="settings-toggle-track" />
                        <span className="settings-toggle-thumb" />
                      </label>
                    </div>
                  </div>
                </div>

                {/* Message Templates */}
                <hr className="settings-separator" />
                <div className="settings-message-templates">
                  <div className="settings-template-header">
                    <MessageSquare size={16} className="settings-template-icon" />
                    <div>
                      <p className="text-sans text-sm font-medium">Message Templates</p>
                      <p className="text-sans text-xs text-muted">
                        Customize messages for each event. Use <code className="settings-code-inline">[meeting-id]</code> as a placeholder for the actual meeting ID.
                      </p>
                    </div>
                  </div>

                  {notifyOnStart && (
                    <div className="settings-field">
                      <label className="text-sans font-medium" htmlFor="start-message">
                        Start Message
                      </label>
                      <Textarea
                        id="start-message"
                        value={startMessage}
                        onChange={(e) => setStartMessage(e.target.value)}
                        placeholder="Transcription started..."
                        rows={3}
                      />
                      <div className="settings-template-hint">
                        <ExternalLink size={12} />
                        <p className="text-sans text-xs text-muted">
                          Include links to live transcripts or your privacy policy
                        </p>
                      </div>
                    </div>
                  )}

                  {notifyOnPause && (
                    <div className="settings-field">
                      <label className="text-sans font-medium" htmlFor="pause-message">
                        Pause Message
                      </label>
                      <Textarea
                        id="pause-message"
                        value={pauseMessage}
                        onChange={(e) => setPauseMessage(e.target.value)}
                        placeholder="Transcription paused."
                        rows={2}
                      />
                    </div>
                  )}

                  {notifyOnResume && (
                    <div className="settings-field">
                      <label className="text-sans font-medium" htmlFor="resume-message">
                        Resume Message
                      </label>
                      <Textarea
                        id="resume-message"
                        value={resumeMessage}
                        onChange={(e) => setResumeMessage(e.target.value)}
                        placeholder="Transcription resumed."
                        rows={2}
                      />
                    </div>
                  )}

                  {notifyOnStop && (
                    <div className="settings-field">
                      <label className="text-sans font-medium" htmlFor="stop-message">
                        Stop Message
                      </label>
                      <Textarea
                        id="stop-message"
                        value={stopMessage}
                        onChange={(e) => setStopMessage(e.target.value)}
                        placeholder="Transcription stopped. Transcript will be available shortly."
                        rows={2}
                      />
                    </div>
                  )}

                  {notifyOnRestart && (
                    <div className="settings-field">
                      <label className="text-sans font-medium" htmlFor="restart-message">
                        Restart Message
                      </label>
                      <Textarea
                        id="restart-message"
                        value={restartMessage}
                        onChange={(e) => setRestartMessage(e.target.value)}
                        placeholder="Transcription restarted."
                        rows={2}
                      />
                    </div>
                  )}
                </div>

                {/* Preview */}
                {notifyOnStart && (
                  <>
                    <hr className="settings-separator" />
                    <div className="settings-preview-section">
                      <p className="text-sans text-sm font-medium">Preview</p>
                      <div className="settings-preview">
                        <div className="settings-preview-bubble">
                          <MessageSquare size={16} className="settings-preview-icon" />
                          <div className="settings-preview-content">
                            <p className="text-sans text-xs font-medium">Your name</p>
                            <p className="text-sans text-xs settings-preview-text">
                              {startMessage.replace(/\[meeting-id\]/g, 'abc-123-xyz')}
                            </p>
                          </div>
                        </div>
                      </div>
                      <p className="text-sans text-xs text-muted">
                        This is how your start message will appear in Zoom chat
                      </p>
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        </Card>
      </section>

      {/* Voice Commands */}
      <section className="settings-section">
        <h2 className="text-serif text-xl">Voice Commands</h2>
        <Card>
          <div className="settings-card-inner">
            <div className="settings-toggle-row">
              <div className="settings-toggle-text">
                <div className="settings-dev-header">
                  <Volume2 size={16} />
                  <label className="text-sans font-medium">Show Arlo Responses</label>
                </div>
                <p className="text-sans text-sm text-muted">
                  Display Arlo&apos;s voice command responses in the meeting view.
                  Turn off for cleaner demos.
                </p>
              </div>
              <label className="settings-toggle">
                <input
                  type="checkbox"
                  checked={showVoiceResponses}
                  onChange={(e) => setShowVoiceResponses(e.target.checked)}
                />
                <span className="settings-toggle-track" />
                <span className="settings-toggle-thumb" />
              </label>
            </div>
          </div>
        </Card>
      </section>

      {/* Developer Tools */}
      <section className="settings-section">
        <h2 className="text-serif text-xl">Developer Tools</h2>
        <Card>
          <div className="settings-card-inner">
            <div className="settings-dev-row">
              <div className="settings-dev-info">
                <div className="settings-dev-header">
                  <Terminal size={16} />
                  <label className="text-sans font-medium">
                    {rtmsActive ? 'Stop' : 'Start'} Transcription via REST API
                  </label>
                </div>
                <p className="text-sans text-sm text-muted">
                  Test {rtmsActive ? 'stopping' : 'starting'} RTMS using Zoom&apos;s participant REST API instead of the client SDK.
                  Requires OAuth scope: <code className="settings-code-inline">meeting:update:participant_rtms_app_status</code>
                </p>
                {!meetingId && (
                  <p className="text-sans text-xs text-muted" style={{ marginTop: 8, fontStyle: 'italic' }}>
                    Join a meeting to enable this feature.
                  </p>
                )}
              </div>
              <Button
                variant={rtmsActive ? 'destructive' : 'outline'}
                disabled={!meetingId || apiActionLoading || rtmsLoading}
                onClick={async () => {
                  setApiStartSuccess(false);
                  const result = rtmsActive ? await stopRTMSViaAPI() : await startRTMSViaAPI();
                  if (result.success) {
                    setApiStartSuccess(true);
                    setTimeout(() => setApiStartSuccess(false), 5000);
                  }
                }}
              >
                {apiActionLoading
                  ? (rtmsActive ? 'Stopping...' : 'Starting...')
                  : (rtmsActive ? 'Stop via API' : 'Start via API')}
              </Button>
            </div>
            {apiStartSuccess && (
              <div className="settings-api-feedback settings-api-success">
                <CheckCircle2 size={14} />
                <span className="text-sans text-sm">Request sent. Waiting for Zoom to confirm…</span>
              </div>
            )}
            {apiActionError && (
              <div className="settings-api-feedback settings-api-error">
                <XCircle size={14} />
                <span className="text-sans text-sm">{apiActionError}</span>
              </div>
            )}

            <hr className="settings-separator" />

            {/* Show AI Prompts Toggle */}
            <div className="settings-toggle-row">
              <div className="settings-toggle-text">
                <div className="settings-dev-header">
                  <Code size={16} />
                  <label className="text-sans font-medium" htmlFor="show-ai-prompts">
                    Show AI Prompts
                  </label>
                </div>
                <p className="text-sans text-sm text-muted">
                  Display the prompts powering AI features. When enabled, an info icon
                  appears next to AI-powered components showing the exact prompt used.
                </p>
                <p className="text-sans text-xs text-muted" style={{ marginTop: 4 }}>
                  Useful for developers exploring how Arlo works.
                </p>
              </div>
              <label className="settings-toggle">
                <input
                  type="checkbox"
                  id="show-ai-prompts"
                  checked={showAIPrompts}
                  onChange={(e) => setShowAIPrompts(e.target.checked)}
                />
                <span className="settings-toggle-track" />
                <span className="settings-toggle-thumb" />
              </label>
            </div>

            <hr className="settings-separator" />

            {/* Compliance Advisor Toggle */}
            <div className="settings-toggle-row">
              <div className="settings-toggle-text">
                <div className="settings-dev-header">
                  <Shield size={16} />
                  <label className="text-sans font-medium" htmlFor="compliance-advisor">
                    Compliance Advisor
                  </label>
                </div>
                <p className="text-sans text-sm text-muted">
                  Real-time compliance monitoring with vertical-specific rules.
                  Detects potential compliance risks based on conversation content.
                </p>
                <p className="text-sans text-xs text-muted" style={{ marginTop: 4 }}>
                  Healthcare: HIPAA/PHI • Legal: Privilege/Ethics • Sales: Promises/Pricing • Support: SLA/Refunds
                </p>
              </div>
              <label className="settings-toggle">
                <input
                  type="checkbox"
                  id="compliance-advisor"
                  checked={complianceEnabled}
                  onChange={(e) => setComplianceEnabled(e.target.checked)}
                />
                <span className="settings-toggle-track" />
                <span className="settings-toggle-thumb" />
              </label>
            </div>
          </div>
        </Card>
      </section>

      {/* The earlier in-meeting dashboard: only reachable from here, and only in a meeting */}
      {inMeeting && (
        <section className="settings-section">
          <Card>
            <div className="settings-card-inner">
              <div className="settings-toggle-row">
                <div className="settings-toggle-text">
                  <Link
                    className="text-sans font-medium settings-classic-link"
                    to={`/meeting/${encodeURIComponent(meetingId)}/classic`}
                  >
                    Classic dashboard
                  </Link>
                  <p className="text-sans text-sm text-muted">
                    The earlier dashboard, kept while the new screens are tried.
                  </p>
                </div>
                <ChevronRight size={16} aria-hidden="true" />
              </div>
            </div>
          </Card>
        </section>
      )}
    </div>
  );
}
