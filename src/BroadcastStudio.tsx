import { useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  LocalAudioTrack,
  LocalVideoTrack,
  Room,
  RoomEvent,
} from 'livekit-client';
import { supabase } from './supabaseClient';
import { invokeLiveBroadcast } from './liveBroadcastApi';
import './LiveBroadcast.css';

type BroadcastStudioProps = {
  isBroadcastAdmin: boolean;
  onClose: () => void;
};

type DeviceOption = {
  deviceId: string;
  label: string;
};

type BroadcastType = 'video' | 'audio';

export default function BroadcastStudio({ isBroadcastAdmin, onClose }: BroadcastStudioProps) {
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
  const [broadcastType, setBroadcastType] = useState<BroadcastType>('audio');
  const [cameraFacingMode, setCameraFacingMode] = useState<'user' | 'environment'>('user');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [isAuthorized, setIsAuthorized] = useState(false);
  const [permissionReady, setPermissionReady] = useState(false);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [microphoneMuted, setMicrophoneMuted] = useState(false);
  const [broadcastStatus, setBroadcastStatus] = useState<'offline' | 'connecting' | 'live' | 'reconnecting'>('offline');
  const [viewerCount, setViewerCount] = useState<number | null>(0);
  const [audioLevel, setAudioLevel] = useState(0);
  const [errorMessage, setErrorMessage] = useState('');
  const [previewError, setPreviewError] = useState('');
  const [shareMessage, setShareMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const isAndroidAdmin = Capacitor.getPlatform() === 'android' && Boolean(isBroadcastAdmin);
  const isLive = broadcastStatus === 'live';
  const isAndroidLive = isAndroidAdmin && broadcastType === 'video' && isLive;

  const requestCameraStream = async (
    facingMode: 'user' | 'environment',
    audio: boolean | MediaTrackConstraints,
    videoDevice = '',
  ): Promise<MediaStream> => {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Camera and microphone access requires a supported browser and a secure HTTPS connection.');
    }

    const defaultVideoConstraints: MediaTrackConstraints = videoDevice
      ? { deviceId: { exact: videoDevice } }
      : { facingMode };
    if (!isAndroidAdmin) {
      return navigator.mediaDevices.getUserMedia({ video: defaultVideoConstraints, audio });
    }

    const portraitVideoConstraints: MediaTrackConstraints = {
      ...(videoDevice ? { deviceId: { exact: videoDevice } } : { facingMode }),
      width: { ideal: 720 },
      height: { ideal: 1280 },
      aspectRatio: { ideal: 9 / 16 },
    };
    try {
      return await navigator.mediaDevices.getUserMedia({
        video: portraitVideoConstraints,
        audio,
      });
    } catch (error) {
      if (!(error instanceof Error) || !['OverconstrainedError', 'ConstraintNotSatisfiedError'].includes(error.name)) {
        throw error;
      }
      return navigator.mediaDevices.getUserMedia({
        video: videoDevice ? { deviceId: { exact: videoDevice } } : { facingMode },
        audio,
      });
    }
  };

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
    setMicrophoneMuted(false);
    setIsPreviewing(false);
  };

  const startPreview = async (
    videoDevice = selectedVideo,
    audioDevice = selectedAudio,
    facingMode = cameraFacingMode,
    mediaType = broadcastType,
  ) => {
    setPreviewError('');
    stopPreview();

    let stream: MediaStream | null = null;
    try {
      const audioConstraints: MediaTrackConstraints | true = audioDevice
        ? { deviceId: { exact: audioDevice } }
        : true;
      stream = mediaType === 'video'
        ? await requestCameraStream(facingMode, audioConstraints, videoDevice)
        : await navigator.mediaDevices.getUserMedia({ video: false, audio: audioConstraints });

      const microphoneTrack = stream.getAudioTracks()[0];
      if (!microphoneTrack) throw new Error('No microphone track was returned by the browser.');
      audioTrackRef.current = new LocalAudioTrack(microphoneTrack);

      if (mediaType === 'video') {
        const cameraTrack = stream.getVideoTracks()[0];
        if (!cameraTrack) throw new Error('No camera track was returned by the browser.');
        videoTrackRef.current = new LocalVideoTrack(cameraTrack);
        const videoElement = previewVideoRef.current;
        if (!videoElement) throw new Error('The video preview element is unavailable.');
        videoElement.muted = true;
        videoElement.autoplay = true;
        videoElement.playsInline = true;
        videoTrackRef.current.attach(videoElement);
        await videoElement.play();
      }
      setIsPreviewing(true);

      try {
        const audioContext = new AudioContext();
        audioContextRef.current = audioContext;
        await audioContext.resume();
        const source = audioContext.createMediaStreamSource(
          new MediaStream([audioTrackRef.current.mediaStreamTrack]),
        );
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
        setPreviewError(`Input preview is active, but audio monitoring failed: ${error instanceof Error ? error.message : 'Audio monitoring is unavailable.'}`);
      }

      void refreshDevices().catch((error: unknown) => {
        setPreviewError(`Preview is active, but input devices could not be refreshed: ${error instanceof Error ? error.message : 'Device enumeration failed.'}`);
      });
    } catch (error) {
      stream?.getTracks().forEach((track) => track.stop());
      stopPreview();
      const name = error instanceof DOMException ? error.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
        setPreviewError(
          mediaType === 'video'
            ? 'Camera and microphone access was denied. Allow both permissions in your browser or Android app settings, then retry.'
            : 'Microphone access was denied. Allow microphone permission in your browser or Android app settings, then retry.',
        );
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setPreviewError('The selected camera or microphone was not found. Connect an input device and try again.');
      } else {
        setPreviewError(error instanceof Error ? error.message : 'The selected camera or microphone could not be opened.');
      }
    }
  };

  const flipCamera = async () => {
    const nextFacingMode = cameraFacingMode === 'user' ? 'environment' : 'user';
    setCameraFacingMode(nextFacingMode);
    setSelectedVideo('');
    if (broadcastStatus !== 'live' && broadcastStatus !== 'reconnecting') {
      if (isPreviewing) void startPreview('', selectedAudio, nextFacingMode, 'video');
      return;
    }

    const room = roomRef.current;
    const currentTrack = videoTrackRef.current;
    if (!room || !navigator.mediaDevices?.getUserMedia) {
      setPreviewError('The active camera could not be switched. End the broadcast before retrying.');
      return;
    }

    setBusy(true);
    setPreviewError('');
    let replacementStream: MediaStream | null = null;
    try {
      if (currentTrack) {
        await room.localParticipant.unpublishTrack(currentTrack, false);
        if (previewVideoRef.current) currentTrack.detach(previewVideoRef.current);
        currentTrack.stop();
        videoTrackRef.current = null;
      }

      replacementStream = await requestCameraStream(nextFacingMode, false);
      const mediaTrack = replacementStream.getVideoTracks()[0];
      if (!mediaTrack) throw new Error('No camera track was returned by the browser.');
      const replacementTrack = new LocalVideoTrack(mediaTrack);
      videoTrackRef.current = replacementTrack;
      if (previewVideoRef.current) {
        replacementTrack.attach(previewVideoRef.current);
        await previewVideoRef.current.play();
      }
      await room.localParticipant.publishTrack(replacementTrack);
    } catch (error) {
      replacementStream?.getTracks().forEach((track) => track.stop());
      videoTrackRef.current?.stop();
      videoTrackRef.current = null;
      if (previewVideoRef.current) previewVideoRef.current.srcObject = null;
      setPreviewError(
        error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError')
          ? 'Camera access was denied while switching cameras. Allow camera permission and try again.'
          : error instanceof Error ? `Could not switch cameras: ${error.message}` : 'Could not switch cameras.',
      );
    } finally {
      setBusy(false);
    }
  };

  const toggleMicrophone = async () => {
    const audioTrack = audioTrackRef.current;
    if (!audioTrack) {
      setErrorMessage('The microphone is not available.');
      return;
    }
    try {
      if (microphoneMuted) {
        await audioTrack.unmute();
      } else {
        await audioTrack.mute();
      }
      setMicrophoneMuted(!microphoneMuted);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'The microphone state could not be changed.');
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
      stopPreview();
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
        const stream = broadcastType === 'video'
          ? await requestCameraStream(cameraFacingMode, true)
          : await navigator.mediaDevices.getUserMedia({ video: false, audio: true });
        stream.getTracks().forEach((track) => track.stop());
        await refreshDevices();
        setPermissionReady(true);
      } catch (error) {
        const name = error instanceof DOMException ? error.name : '';
        setErrorMessage(
          name === 'NotAllowedError' || name === 'PermissionDeniedError'
            ? broadcastType === 'video'
              ? 'Camera and microphone access was denied. Allow both permissions in your browser or Android app settings, then retry.'
              : 'Microphone access was denied. Allow microphone permission in your browser or Android app settings, then retry.'
            : error instanceof Error ? error.message : 'Media input permission could not be granted.',
        );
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
      setErrorMessage(
        broadcastType === 'video'
          ? 'Enable camera and microphone access before going live.'
          : 'Enable microphone access before going live.',
      );
      return;
    }
    if (broadcastType === 'video' && !videoTrackRef.current) {
      setErrorMessage('Preview a camera before going live in Camera Live mode.');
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
          stopPreview();
          void invokeLiveBroadcast('end').catch((error) => {
            setErrorMessage(error instanceof Error ? error.message : 'The disconnected broadcast could not be ended.');
          });
        }
      });
      setBroadcastStatus('connecting');
      await room.connect(credentials.url, credentials.token);
      if (broadcastType === 'video' && videoTrackRef.current) {
        await room.localParticipant.publishTrack(videoTrackRef.current);
      }
      await room.localParticipant.publishTrack(audioTrackRef.current);
      await invokeLiveBroadcast('start', { title, description, broadcast_type: broadcastType });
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
      <main
        className={[
          'broadcast-studio',
          isAndroidAdmin ? 'is-android-admin' : '',
          isAndroidAdmin && broadcastType === 'video' ? 'is-android-admin-camera' : '',
          isAndroidLive ? 'is-android-live' : '',
        ].filter(Boolean).join(' ')}
      >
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
    <main
      className={[
        'broadcast-studio',
        isAndroidAdmin ? 'is-android-admin' : '',
        isAndroidAdmin && broadcastType === 'video' ? 'is-android-admin-camera' : '',
        isAndroidLive ? 'is-android-live' : '',
      ].filter(Boolean).join(' ')}
    >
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
          <div className={`broadcast-studio-mode-selector`} role="group" aria-label="Broadcast type">
            <button
              type="button"
              aria-pressed={broadcastType === 'audio'}
              onClick={() => {
                stopPreview();
                setBroadcastType('audio');
                setPreviewError('');
              }}
              disabled={busy || broadcastStatus !== 'offline'}
            >
              Audio Only (Radio)
            </button>
            <button
              type="button"
              aria-pressed={broadcastType === 'video'}
              onClick={() => {
                stopPreview();
                setBroadcastType('video');
                setPreviewError('');
              }}
              disabled={busy || broadcastStatus !== 'offline'}
            >
              Camera Live
            </button>
          </div>
          <div
            className={`broadcast-studio-preview ${isPreviewing && broadcastType === 'video' ? 'is-previewing' : ''} ${broadcastType === 'audio' ? 'is-audio-only' : ''}`}
            style={isAndroidAdmin && broadcastType === 'video' && !isAndroidLive
              ? { width: '100%', height: '100%', minHeight: '60vh' }
              : undefined}
          >
            <video
              ref={previewVideoRef}
              autoPlay
              muted
              playsInline
              style={isAndroidAdmin && broadcastType === 'video'
                ? {
                  width: '100%',
                  height: '100%',
                  objectFit: 'cover',
                  transform: cameraFacingMode === 'user' ? 'scaleX(-1)' : 'scaleX(1)',
                }
                : undefined}
            />
            {isAndroidLive && (
              <div className="broadcast-studio-live-controls">
                <div className="broadcast-studio-live-controls-top">
                  <span className="broadcast-studio-live-badge">● LIVE</span>
                  <div className="broadcast-studio-live-control-buttons">
                    <button type="button" onClick={() => void flipCamera()} disabled={busy}>
                      Flip camera
                    </button>
                    <button type="button" onClick={() => void toggleMicrophone()} disabled={busy}>
                      {microphoneMuted ? 'Turn mic on' : 'Mute mic'}
                    </button>
                  </div>
                </div>
                {(previewError || errorMessage) && (
                  <p className="broadcast-studio-live-error" role="alert">
                    {previewError || errorMessage}
                  </p>
                )}
                <button
                  className="broadcast-studio-end-live"
                  type="button"
                  onClick={() => void endBroadcast()}
                  disabled={busy}
                >
                  {busy ? 'ENDING…' : 'End Live'}
                </button>
              </div>
            )}
            {broadcastType === 'audio' ? (
              <span>{isPreviewing ? 'Microphone preview is active.' : 'Audio-only mode will publish microphone audio.'}</span>
            ) : !isPreviewing ? (
              <span>Allow camera and microphone access, then start the preview.</span>
            ) : null}
          </div>
          {previewError && <p className="broadcast-studio-alert" role="alert">{previewError}</p>}
          <div className="broadcast-studio-form">
            {broadcastType === 'video' && (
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
                    if (isPreviewing) void startPreview(deviceId, selectedAudio, cameraFacingMode, 'video');
                  }}
                  disabled={busy || broadcastStatus !== 'offline'}
                  aria-describedby="broadcast-video-input-help"
                >
                  <option value="">
                    {videoDevices.length > 0
                      ? `Use ${cameraFacingMode === 'user' ? 'front' : 'back'} camera`
                      : permissionReady ? 'No camera input devices found' : 'Allow access to list cameras'}
                  </option>
                  {videoDevices.map((device) => <option key={device.deviceId} value={device.deviceId}>{device.label}</option>)}
                </select>
                <span id="broadcast-video-input-help">
                  {permissionReady
                    ? `Choose a camera. Current facing: ${cameraFacingMode === 'user' ? 'front' : 'back'}.`
                    : 'Select this field or enable camera access to grant permission.'}
                </span>
              </label>
            )}
            <label>
              Audio input
              <select
                value={selectedAudio}
                onChange={(event) => {
                  const deviceId = event.target.value;
                  setSelectedAudio(deviceId);
                  if (isPreviewing) void startPreview(selectedVideo, deviceId, cameraFacingMode, broadcastType);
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
              <button type="button" onClick={() => void enableDevices()}>
                {broadcastType === 'video' ? 'Enable camera and microphone' : 'Enable microphone'}
              </button>
            ) : (
              <>
                <button type="button" onClick={() => void startPreview()} disabled={busy || broadcastStatus !== 'offline'}>
                  {isPreviewing ? 'Refresh input preview' : 'Preview selected inputs'}
                </button>
                {broadcastType === 'video' && (
                  <button
                    type="button"
                    onClick={() => void flipCamera()}
                    disabled={busy || (broadcastStatus !== 'offline' && broadcastStatus !== 'live')}
                  >
                    Flip Camera
                  </button>
                )}
                {isPreviewing && (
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
