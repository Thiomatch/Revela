import { useEffect, useRef, useState } from 'react';
import {
  createLocalAudioTrack,
  createLocalVideoTrack,
  Room,
  RoomEvent,
  type LocalAudioTrack,
  type LocalVideoTrack,
} from 'livekit-client';
import { supabase } from './supabaseClient';
import { invokeLiveBroadcast } from './liveBroadcastApi';
import './LiveBroadcast.css';

type BroadcastStudioProps = {
  onClose: () => void;
};

type DeviceOption = {
  deviceId: string;
  label: string;
};

export default function BroadcastStudio({ onClose }: BroadcastStudioProps) {
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const videoTrackRef = useRef<LocalVideoTrack | null>(null);
  const audioTrackRef = useRef<LocalAudioTrack | null>(null);
  const roomRef = useRef<Room | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const meterTimerRef = useRef<number | null>(null);
  const permissionRequestRef = useRef<Promise<void> | null>(null);
  const manualStopRef = useRef(false);
  const [videoDevices, setVideoDevices] = useState<DeviceOption[]>([]);
  const [audioDevices, setAudioDevices] = useState<DeviceOption[]>([]);
  const [selectedVideo, setSelectedVideo] = useState('');
  const [selectedAudio, setSelectedAudio] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [isAuthorized, setIsAuthorized] = useState(false);
  const [permissionReady, setPermissionReady] = useState(false);
  const [isVideoPreviewing, setIsVideoPreviewing] = useState(false);
  const [broadcastStatus, setBroadcastStatus] = useState<'offline' | 'connecting' | 'live' | 'reconnecting'>('offline');
  const [viewerCount, setViewerCount] = useState<number | null>(0);
  const [audioLevel, setAudioLevel] = useState(0);
  const [errorMessage, setErrorMessage] = useState('');
  const [previewError, setPreviewError] = useState('');
  const [shareMessage, setShareMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const refreshDevices = async () => {
    if (!navigator.mediaDevices?.enumerateDevices) {
      throw new Error('This browser does not support camera and microphone selection.');
    }
    const devices = await navigator.mediaDevices.enumerateDevices();
    const videos = devices
      .filter((device) => device.kind === 'videoinput')
      .map((device, index) => ({ deviceId: device.deviceId, label: device.label || `Camera ${index + 1}` }));
    const audios = devices
      .filter((device) => device.kind === 'audioinput')
      .map((device, index) => ({ deviceId: device.deviceId, label: device.label || `Microphone ${index + 1}` }));
    setVideoDevices(videos);
    setAudioDevices(audios);
    setSelectedVideo((current) => current || videos[0]?.deviceId || '');
    setSelectedAudio((current) => current || audios[0]?.deviceId || '');
  };

  const stopPreview = () => {
    if (meterTimerRef.current !== null) {
      window.clearInterval(meterTimerRef.current);
      meterTimerRef.current = null;
    }
    audioContextRef.current?.close();
    audioContextRef.current = null;
    if (videoTrackRef.current && previewVideoRef.current) {
      videoTrackRef.current.detach(previewVideoRef.current);
    }
    videoTrackRef.current?.stop();
    audioTrackRef.current?.stop();
    videoTrackRef.current = null;
    audioTrackRef.current = null;
    setAudioLevel(0);
    setIsVideoPreviewing(false);
  };

  const startPreview = async (videoDevice = selectedVideo, audioDevice = selectedAudio) => {
    setPreviewError('');
    stopPreview();

    if (!navigator.mediaDevices?.getUserMedia) {
      setPreviewError('Camera access requires a supported browser and a secure HTTPS connection.');
      return;
    }

    let videoTrack: LocalVideoTrack;
    try {
      videoTrack = await createLocalVideoTrack(videoDevice ? { deviceId: videoDevice } : {});
      videoTrackRef.current = videoTrack;
      const videoElement = previewVideoRef.current;
      if (!videoElement) throw new Error('The video preview element is unavailable.');
      videoElement.muted = true;
      videoElement.autoplay = true;
      videoElement.playsInline = true;
      videoTrack.attach(videoElement);
      await videoElement.play();
      setIsVideoPreviewing(true);
    } catch (error) {
      videoTrackRef.current?.stop();
      videoTrackRef.current = null;
      setPreviewError(`Camera/video input failed: ${error instanceof Error ? error.message : 'The selected camera could not be opened.'}`);
      return;
    }

    try {
      const audioTrack = await createLocalAudioTrack(audioDevice ? { deviceId: audioDevice } : {});
      audioTrackRef.current = audioTrack;

      try {
        const audioContext = new AudioContext();
        audioContextRef.current = audioContext;
        await audioContext.resume();
        const source = audioContext.createMediaStreamSource(new MediaStream([audioTrack.mediaStreamTrack]));
        const analyser = audioContext.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        const samples = new Uint8Array(analyser.fftSize);
        meterTimerRef.current = window.setInterval(() => {
          analyser.getByteTimeDomainData(samples);
          const rms = Math.sqrt(samples.reduce((sum, sample) => sum + ((sample - 128) / 128) ** 2, 0) / samples.length);
          setAudioLevel(Math.min(100, Math.round(rms * 250)));
        }, 100);
      } catch (error) {
        setPreviewError(`Camera preview is active, but audio monitoring failed: ${error instanceof Error ? error.message : 'Audio monitoring is unavailable.'}`);
      }

      void refreshDevices().catch((error: unknown) => {
        setPreviewError(`Preview is active, but input devices could not be refreshed: ${error instanceof Error ? error.message : 'Device enumeration failed.'}`);
      });
    } catch (error) {
      setPreviewError(`Camera preview is active, but microphone input failed: ${error instanceof Error ? error.message : 'The selected microphone could not be opened.'}`);
    }
  };

  const endBroadcast = async () => {
    const room = roomRef.current;
    setBusy(true);
    try {
      await invokeLiveBroadcast('end');
      manualStopRef.current = true;
      room?.disconnect(false);
      roomRef.current = null;
      setBroadcastStatus('offline');
      setViewerCount(0);
    } catch (error) {
      setErrorMessage(
        `The broadcast could not be confirmed as ended; it may still be live. ${
          error instanceof Error ? error.message : 'Retry END LIVE or check the broadcast status.'
        }`,
      );
    } finally {
      setBusy(false);
    }
  };

  const getViewerLink = () => {
    const configuredAppUrl = import.meta.env.VITE_PUBLIC_APP_URL?.trim();
    const publicAppUrl = configuredAppUrl || (
      import.meta.env.PROD
        ? 'https://revela-nine.vercel.app'
        : window.location.origin
    );
    let url: URL;
    try {
      url = new URL(publicAppUrl);
    } catch {
      throw new Error('VITE_PUBLIC_APP_URL must be a valid absolute URL.');
    }
    if (import.meta.env.PROD && url.protocol !== 'https:') {
      throw new Error('VITE_PUBLIC_APP_URL must use HTTPS in production.');
    }
    url.search = '';
    url.hash = '';
    url.searchParams.set('watch-live', '1');
    return url.toString();
  };

  const copyViewerLink = async () => {
    setShareMessage('');
    let viewerLink: string;
    try {
      viewerLink = getViewerLink();
    } catch (error) {
      setShareMessage(error instanceof Error ? error.message : 'The viewer link could not be generated.');
      return;
    }
    try {
      await navigator.clipboard.writeText(viewerLink);
      setShareMessage('Viewer link copied to clipboard.');
    } catch {
      setShareMessage(`Copy the viewer link manually: ${viewerLink}`);
    }
  };

  const shareBroadcast = async () => {
    setShareMessage('');
    let viewerLink: string;
    try {
      viewerLink = getViewerLink();
    } catch (error) {
      setShareMessage(error instanceof Error ? error.message : 'The viewer link could not be generated.');
      return;
    }
    if (!navigator.share) {
      await copyViewerLink();
      return;
    }

    try {
      await navigator.share({
        title: title.trim() || 'REVELA Live',
        text: 'Watch the live broadcast on REVELA.',
        url: viewerLink,
      });
      setShareMessage('Broadcast link shared.');
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      setShareMessage('Could not open the share dialog. Use Copy Viewer Link instead.');
    }
  };

  useEffect(() => {
    let active = true;
    void supabase.auth.getUser().then(({ data, error }) => {
      if (error) throw error;
      const authorized = data.user?.app_metadata?.revela_agreement_admin === true;
      if (active) {
        setIsAuthorized(authorized);
        if (!authorized) setErrorMessage('Only the registered REVELA administrator may open the Broadcast Studio.');
      }
    }).catch((error: unknown) => {
      if (active) setErrorMessage(error instanceof Error ? error.message : 'Administrator access could not be verified.');
    });

    return () => {
      active = false;
      manualStopRef.current = true;
      roomRef.current?.disconnect(false);
      roomRef.current = null;
      stopPreview();
    };
  }, []);

  useEffect(() => {
    if (!isAuthorized) return undefined;
    let active = true;
    const refreshStatus = async () => {
      try {
        const state = await invokeLiveBroadcast('status');
        if (active) {
          setViewerCount(state.viewer_count ?? null);
          setBroadcastStatus((current) => current === 'connecting' || current === 'reconnecting'
            ? current
            : state.is_live ? 'live' : 'offline');
        }
      } catch (error) {
        if (active) setErrorMessage(error instanceof Error ? error.message : 'Viewer status could not be loaded.');
      }
    };
    void refreshStatus();
    const timer = window.setInterval(() => void refreshStatus(), 12000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [isAuthorized, broadcastStatus]);

  useEffect(() => {
    if (broadcastStatus !== 'live' && broadcastStatus !== 'reconnecting') return undefined;
    let active = true;
    const sendHeartbeat = async () => {
      try {
        await invokeLiveBroadcast('heartbeat');
      } catch (error) {
        if (active) setErrorMessage(error instanceof Error ? error.message : 'The broadcast heartbeat failed.');
      }
    };
    void sendHeartbeat();
    const timer = window.setInterval(() => void sendHeartbeat(), 20000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [broadcastStatus]);

  const enableDevices = () => {
    if (permissionRequestRef.current) return permissionRequestRef.current;
    setErrorMessage('');
    const request = (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('Camera and microphone access requires a supported browser and a secure HTTPS connection.');
        }
        const stream = await navigator.mediaDevices.getUserMedia({ video: true });
        stream.getTracks().forEach((track) => track.stop());
        await refreshDevices();
        setPermissionReady(true);
      } catch (error) {
        setErrorMessage(error instanceof Error ? error.message : 'Camera and microphone permission was denied.');
      } finally {
        permissionRequestRef.current = null;
      }
    })();
    permissionRequestRef.current = request;
    return request;
  };

  const startBroadcast = async () => {
    setErrorMessage('');
    if (!title.trim()) {
      setErrorMessage('Enter a programme title before going live.');
      return;
    }
    if (!permissionReady) {
      setErrorMessage('Enable video input and grant camera access before going live.');
      return;
    }
    if (!videoTrackRef.current) {
      setErrorMessage('Preview a camera or video input before going live.');
      return;
    }
    if (!audioTrackRef.current) {
      setErrorMessage('Preview a microphone input before going live.');
      return;
    }
    setBusy(true);
    manualStopRef.current = false;
    let room: Room | null = null;
    try {
      const credentials = await invokeLiveBroadcast('publisher-token');
      if (!credentials.url || !credentials.token) throw new Error('The broadcaster access token is incomplete.');
      room = new Room({ adaptiveStream: true, dynacast: true });
      roomRef.current = room;
      room.on(RoomEvent.Reconnecting, () => setBroadcastStatus('reconnecting'));
      room.on(RoomEvent.Reconnected, () => setBroadcastStatus('live'));
      room.on(RoomEvent.Disconnected, () => {
        if (!manualStopRef.current) {
          setBroadcastStatus('offline');
          void invokeLiveBroadcast('end').catch((error) => {
            setErrorMessage(error instanceof Error ? error.message : 'The disconnected broadcast could not be ended.');
          });
        }
      });
      setBroadcastStatus('connecting');
      await room.connect(credentials.url, credentials.token);
      await room.localParticipant.publishTrack(videoTrackRef.current);
      await room.localParticipant.publishTrack(audioTrackRef.current);
      await invokeLiveBroadcast('start', { title, description });
      setBroadcastStatus('live');
    } catch (error) {
      manualStopRef.current = true;
      room?.disconnect(false);
      roomRef.current = null;
      setBroadcastStatus('offline');
      setErrorMessage(error instanceof Error ? error.message : 'The broadcast could not be started.');
    } finally {
      setBusy(false);
    }
  };

  if (!isAuthorized) {
    return (
      <main className="broadcast-studio">
        <header className="broadcast-studio-header">
          <h1>REVELA Broadcast Studio</h1>
          <button type="button" onClick={onClose}>Back to REVELA</button>
        </header>
        <p className="broadcast-studio-alert" role="alert">
          {errorMessage || 'Verifying administrator access…'}
        </p>
      </main>
    );
  }

  return (
    <main className="broadcast-studio">
      <header className="broadcast-studio-header">
        <div>
          <span className={`broadcast-studio-status ${broadcastStatus === 'live' ? 'is-live' : ''}`}>
            {broadcastStatus === 'live' ? '● LIVE' : broadcastStatus === 'connecting' ? 'CONNECTING' : broadcastStatus === 'reconnecting' ? 'RECONNECTING' : 'OFFLINE'}
          </span>
          <h1>REVELA Broadcast Studio</h1>
        </div>
        <button type="button" onClick={onClose} disabled={broadcastStatus !== 'offline'}>
          Back to REVELA
        </button>
      </header>

      <div className="broadcast-studio-layout">
        <section className="broadcast-studio-panel" aria-label="Broadcast inputs">
          <h2>Input preview</h2>
          <div className={`broadcast-studio-preview ${isVideoPreviewing ? 'is-previewing' : ''}`}>
            <video ref={previewVideoRef} autoPlay muted playsInline />
            {!isVideoPreviewing && <span>Connect your video mixer or capture device, then start the preview.</span>}
          </div>
          {previewError && <p className="broadcast-studio-alert" role="alert">{previewError}</p>}
          <div className="broadcast-studio-form">
            <label>
              Video input
              <select
                value={selectedVideo}
                onFocus={() => {
                  if (!permissionReady) void enableDevices();
                }}
                onChange={(event) => {
                  const deviceId = event.target.value;
                  setSelectedVideo(deviceId);
                  if (isVideoPreviewing) void startPreview(deviceId, selectedAudio);
                }}
                disabled={busy || broadcastStatus !== 'offline'}
                aria-describedby="broadcast-video-input-help"
              >
                {videoDevices.length === 0 && (
                  <option value="">
                    {permissionReady ? 'No video input devices found' : 'Allow access to list video inputs'}
                  </option>
                )}
                {videoDevices.map((device) => <option key={device.deviceId} value={device.deviceId}>{device.label}</option>)}
              </select>
              <span id="broadcast-video-input-help">
                {permissionReady
                  ? 'Choose a connected camera or video capture device.'
                  : 'Select this field or enable video access to grant camera permission.'}
              </span>
            </label>
            <label>
              Audio input
              <select
                value={selectedAudio}
                onChange={(event) => {
                  const deviceId = event.target.value;
                  setSelectedAudio(deviceId);
                  if (isVideoPreviewing) void startPreview(selectedVideo, deviceId);
                }}
                disabled={!permissionReady || busy || broadcastStatus !== 'offline'}
              >
                {audioDevices.length === 0 && <option value="">No microphone input found</option>}
                {audioDevices.map((device) => <option key={device.deviceId} value={device.deviceId}>{device.label}</option>)}
              </select>
            </label>
            <div>
              <label htmlFor="broadcast-audio-meter">Audio input level</label>
              <div id="broadcast-audio-meter" className="broadcast-studio-meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={audioLevel}>
                <span style={{ width: `${audioLevel}%` }} />
              </div>
            </div>
          </div>
          <div className="broadcast-studio-actions">
            {!permissionReady ? (
              <button type="button" onClick={() => void enableDevices()}>Enable video input</button>
            ) : (
              <>
                <button type="button" onClick={() => void startPreview()} disabled={busy || broadcastStatus !== 'offline'}>
                  {isVideoPreviewing ? 'Refresh input preview' : 'Preview selected inputs'}
                </button>
                {isVideoPreviewing && (
                  <button type="button" onClick={stopPreview} disabled={busy || broadcastStatus !== 'offline'}>
                    Stop preview
                  </button>
                )}
              </>
            )}
          </div>
        </section>

        <section className="broadcast-studio-panel" aria-label="Programme details and broadcast controls">
          <h2>Programme</h2>
          <div className="broadcast-studio-form">
            <label>
              Programme title
              <input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={140} placeholder="Enter the live programme title" />
            </label>
            <label>
              Description
              <textarea value={description} onChange={(event) => setDescription(event.target.value)} maxLength={2000} placeholder="Tell viewers what this programme is about" />
            </label>
          </div>
          <p className={`broadcast-studio-status ${broadcastStatus === 'live' ? 'is-live' : ''}`}>
            {broadcastStatus === 'live' ? `LIVE · ${viewerCount ?? '—'} viewers` : 'OFFLINE'}
          </p>
          <div className="broadcast-studio-actions">
            <button
              className="broadcast-go-live"
              type="button"
              onClick={() => void startBroadcast()}
              disabled={busy || broadcastStatus !== 'offline'}
            >
              {broadcastStatus === 'connecting' || busy ? 'CONNECTING…' : 'GO LIVE'}
            </button>
            <button type="button" onClick={() => void endBroadcast()} disabled={broadcastStatus === 'offline' || busy}>
              END LIVE
            </button>
            {broadcastStatus === 'live' && (
              <>
                <button type="button" onClick={() => void shareBroadcast()} disabled={busy}>
                  Share Broadcast
                </button>
                <button type="button" onClick={() => void copyViewerLink()} disabled={busy}>
                  Copy Viewer Link
                </button>
              </>
            )}
          </div>
          {errorMessage && <p className="broadcast-studio-alert" role="alert">{errorMessage}</p>}
          {shareMessage && <p className="broadcast-studio-alert broadcast-share-message" role="status">{shareMessage}</p>}
        </section>
      </div>
    </main>
  );
}
