import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  CheckCircle2,
  XCircle,
  MessageSquare,
  ExternalLink,
  Moon,
  Sun,
  Terminal,
} from 'lucide-react';
import { useTheme } from '../contexts/ThemeContext';
import { useServerSettings, useNotesProvider } from '../contexts/ServerSettingsContext';
import { useArlo } from '../contexts/ArloContext';
import { useVoicePreference } from '../hooks/useVoicePreference';
import WhoCanAsk from '../components/arlo/WhoCanAsk';
import ModeChoice from '../components/arlo/ModeChoice';
import { rememberMode } from '../lib/savedMode';
import SettingsToggle from '../components/SettingsToggle';
import { useMeeting } from '../contexts/MeetingContext';
import { useAuth } from '../contexts/AuthContext';
import { useConnectors } from '../contexts/ConnectorsContext';
import GithubConnector from '../components/GithubConnector';
import ZoomDocsConnector from '../components/ZoomDocsConnector';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import Textarea from '../components/ui/Textarea';
import './SettingsView.css';

const DEFAULT_MESSAGES = {
  start: "I'm using a Zoom app, Arlo, to transcribe this meeting and generate a summary.",
  pause: 'Transcription paused.',
  resume: 'Transcription resumed.',
  stop: 'Transcription stopped. Transcript will be available shortly.',
  restart: 'Transcription restarted.',
};

export default function SettingsView() {
  const { theme, toggleTheme } = useTheme();
  const { autoStartAvailable, webSearch, demoMode } = useServerSettings();
  // Who writes the notes on this deployment: said only where it is Zoom AI Services
  const notesProvider = useNotesProvider();
  // On such a deployment an owner chooses for their meeting: Zoom AI Services
  // (when nobody chose) or OpenRouter. The server decides who is an owner
  const {
    role: arloRole, present: arloPresent, notesBy, setNotesBy, whoCanAsk, setWhoCanAsk, mode, modes, setMode,
  } = useArlo();
  // The kind of meeting (demo mode only): the owner's to change while Arlo is
  // in it. The choice shown is what the server holds, so a failed change reads as it was
  const [modeBusy, setModeBusy] = useState(false);
  const [modeFailed, setModeFailed] = useState(false);
  const chooseMode = async (id) => {
    if (modeBusy || id === mode) return;
    setModeBusy(true);
    setModeFailed(false);
    try {
      const taken = await setMode(id);
      if (taken) rememberMode(id);
      else setModeFailed(true);
    } catch {
      setModeFailed(true);
    } finally {
      setModeBusy(false);
    }
  };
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
  const { meetingId, rtmsActive, rtmsLoading, startRTMSViaAPI, stopRTMSViaAPI, apiActionLoading, apiActionError } = useMeeting();
  // Connected accounts are a signed-in person's: a guest has none
  const { isAuthenticated } = useAuth();
  // Whether this person's own voice runs things without the approval sheet
  const voice = useVoicePreference(isAuthenticated === true);
  const { github, zoom } = useConnectors();
  const [apiStartSuccess, setApiStartSuccess] = useState(false);
  const [autoOpen, setAutoOpen] = useState(true);
  const [autoStart, setAutoStart] = useState(true);
  const [settingsUpcoming, setSettingsUpcoming] = useState([]);

  // Chat notifications state
  // Off until the person turns it on: Settings saves this state when it opens,
  // so a default of on would start chat messages for anyone who only looked
  const [chatNotificationsEnabled, setChatNotificationsEnabled] = useState(false);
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

  // Fetch upcoming meetings for auto-open section. Not in demo mode: nothing is
  // stored to open a meeting from, the row is not shown and the setting does nothing
  useEffect(() => {
    if (!autoOpen || demoMode) return;
    fetch('/api/zoom-meetings', { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.meetings) {
          setSettingsUpcoming(data.meetings.slice(0, 3));
        }
      })
      .catch(() => {});
  }, [autoOpen, demoMode]);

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

  return (
    <div className="settings-view">
      <div className="settings-header">
        <div className="settings-header-text">
          <h1 className="text-serif text-2xl">Settings</h1>
          <p className="text-sans text-sm text-muted">
            How Arlo works for you
          </p>
        </div>
        <Button variant="ghost" size="icon" onClick={toggleTheme}>
          {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
        </Button>
      </div>

      {/* This meeting: who may ask Arlo and, in demo mode, the kind of meeting; the owner's to choose while Arlo is in it */}
      {isAuthenticated && arloRole === 'owner' && arloPresent === true && (
        <section className="settings-section">
          <h2 className="text-serif text-xl">This meeting</h2>
          <Card>
            <div className="settings-card-inner">
              <WhoCanAsk value={whoCanAsk} onChange={saveWhoCanAsk} />
              {whoCanAskFailed && (
                <p className="text-sans text-sm text-muted" role="alert">Could not change who can ask. Try again.</p>
              )}
              {modes.length > 0 && mode !== null && (
                <>
                  <hr className="settings-separator" />
                  <ModeChoice
                    value={mode}
                    modes={modes}
                    disabled={modeBusy}
                    zoomWrites={notesProvider === 'zoom' && notesBy !== 'openrouter'}
                    onChange={chooseMode}
                  />
                  {modeFailed && (
                    <p className="text-sans text-sm text-muted" role="alert">Could not change the kind of meeting. Try again.</p>
                  )}
                </>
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
                <SettingsToggle
                  id="act-on-voice"
                  checked={voice.on}
                  disabled={voice.busy}
                  onChange={(e) => voice.set(e.target.checked)}
                />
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

      {/* Starting Arlo. In demo mode nothing is stored to open a meeting from: no
          auto-open row there, and no section when the start row is not offered either */}
      {(!demoMode || autoStartAvailable) && (
      <section className="settings-section">
        <h2 className="text-serif text-xl">Starting Arlo</h2>
        <Card>
          <div className="settings-card-inner">
            {!demoMode && (<>
            <div className="settings-toggle-row">
              <div className="settings-toggle-text">
                <label className="text-sans font-medium" htmlFor="auto-open">
                  Auto-open in meetings
                </label>
                <p className="text-sans text-sm text-muted">
                  Automatically open Arlo when your Zoom meetings start
                </p>
              </div>
              <SettingsToggle
                id="auto-open"
                checked={autoOpen}
                onChange={(e) => setAutoOpen(e.target.checked)}
              />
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
                      <SettingsToggle
                        small
                        checked={meeting.autoOpenEnabled}
                        onChange={() => toggleSettingsUpcoming(meeting.id)}
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}
            </>)}

            {autoStartAvailable && (<>
            {!demoMode && <hr className="settings-separator" />}

            <div className="settings-toggle-row">
              <div className="settings-toggle-text">
                <label className="text-sans font-medium" htmlFor="auto-start">
                  Start transcription when you open this app
                </label>
                <p className="text-sans text-sm text-muted">
                  Transcription begins as soon as you open Arlo in a meeting.
                  If you&apos;re not the host, Arlo will request the host to allow transcription.
                </p>
                {!demoMode && (
                  <p className="text-sans text-xs text-muted" style={{ marginTop: 4 }}>
                    With auto-open enabled, transcription starts as soon as you join.
                  </p>
                )}
              </div>
              <SettingsToggle
                id="auto-start"
                checked={autoStart}
                onChange={(e) => setAutoStart(e.target.checked)}
              />
            </div>
            </>)}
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
                <SettingsToggle
                  id="notes-by-zoom"
                  checked={notesBy !== 'openrouter'}
                  disabled={notesByBusy}
                  onChange={(e) => chooseNotesWriter(e.target.checked)}
                />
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
              <SettingsToggle
                id="chat-notifications"
                checked={chatNotificationsEnabled}
                onChange={(e) => setChatNotificationsEnabled(e.target.checked)}
              />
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
                      <SettingsToggle
                        id="notify-on-start" checked={notifyOnStart} onChange={(e) => setNotifyOnStart(e.target.checked)}
                      />
                    </div>
                    <div className="settings-event-row">
                      <label className="text-sans" htmlFor="notify-on-pause">Pauses</label>
                      <SettingsToggle
                        id="notify-on-pause" checked={notifyOnPause} onChange={(e) => setNotifyOnPause(e.target.checked)}
                      />
                    </div>
                    <div className="settings-event-row">
                      <label className="text-sans" htmlFor="notify-on-resume">Resumes</label>
                      <SettingsToggle
                        id="notify-on-resume" checked={notifyOnResume} onChange={(e) => setNotifyOnResume(e.target.checked)}
                      />
                    </div>
                    <div className="settings-event-row">
                      <label className="text-sans" htmlFor="notify-on-stop">Stops</label>
                      <SettingsToggle
                        id="notify-on-stop" checked={notifyOnStop} onChange={(e) => setNotifyOnStop(e.target.checked)}
                      />
                    </div>
                    <div className="settings-event-row">
                      <label className="text-sans" htmlFor="notify-on-restart">Restarts</label>
                      <SettingsToggle
                        id="notify-on-restart" checked={notifyOnRestart} onChange={(e) => setNotifyOnRestart(e.target.checked)}
                      />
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
          </div>
        </Card>
      </section>
    </div>
  );
}
