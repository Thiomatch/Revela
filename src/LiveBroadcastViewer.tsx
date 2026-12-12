import { useEffect, useRef, useState } from 'react';
import { Room, RoomEvent, type Track } from 'livekit-client';
import { invokeLiveBroadcast, type LiveBroadcastState } from './liveBroadcastApi';
import './LiveBroadcast.css';

type LiveBroadcastViewerProps = {
  onClose: () => void;
};

type ViewerStatus = 'checking' | 'connecting' | 'reconnecting' | 'live' | 'offline';

export default function LiveBroadcastViewer({ onClose }: LiveBroadcastViewerProps) {
  const playerRef = useRef<HTMLDivElement | null>(null);
  const roomRef = useRef<Room | null>(null);
  const [broadcast, setBroadcast] = useState<LiveBroadcastState | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [viewerStatus, setViewerStatus] = useState<ViewerStatus>('checking');
  const [audioNeedsGesture, setAudioNeedsGesture] = useState(false);

  useEffect(() => {
    let active = true;
    const attachedTracks = new Set<Track>();
    let room: Room | null = null;
    let retryTimer: number | null = null;
    let retryDelay = 1000;
    let attemptInProgress = false;
    let hadLiveBroadcast = false;

    const scheduleAttempt = (delay: number) => {
      if (!active || retryTimer !== null) return;
      retryTimer = window.setTimeout(() => {
        retryTimer = null;
        void connect();
      }, delay);
    };

    const releaseRoom = (roomToRelease: Room) => {
      if (room === roomToRelease) room = null;
      if (roomRef.current === roomToRelease) roomRef.current = null;
      for (const track of attachedTracks) {
        track.detach().forEach((element) => element.remove());
      }
      attachedTracks.clear();
      roomToRelease.disconnect();
    };

    const connect = async () => {
      if (!active || attemptInProgress) return;
      attemptInProgress = true;
      let step = 'broadcast status request';
      try {
        const state = await invokeLiveBroadcast('status');
        if (typeof state.is_live !== 'boolean') {
          throw new Error('The broadcast status response did not confirm whether a programme is live.');
        }
        if (!active) return;
        setBroadcast({
          is_live: state.is_live,
          title: state.title ?? '',
          description: state.description ?? '',
          started_at: state.started_at ?? null,
          viewer_count: state.viewer_count ?? null,
        });

        if (!state.is_live) {
          const previousRoom = room;
          if (previousRoom) releaseRoom(previousRoom);
          setViewerStatus('offline');
          setErrorMessage(hadLiveBroadcast ? 'The live programme has ended.' : '');
          retryDelay = 1000;
          scheduleAttempt(12000);
          return;
        }
        hadLiveBroadcast = true;

        if (room) {
          setViewerStatus(roomRef.current === room ? viewerStatusForRoom(room) : 'reconnecting');
          setErrorMessage((current) =>
            current.startsWith('Viewer status request failed;') ? '' : current
          );
          retryDelay = 1000;
          scheduleAttempt(12000);
          return;
        }

        setViewerStatus('connecting');
        step = 'viewer token request';
        const credentials = await invokeLiveBroadcast('join');
        if (!active) return;
        if (!credentials.url || !credentials.token) throw new Error('The viewer access token is incomplete.');
        const nextRoom = new Room({ adaptiveStream: true, dynacast: true });
        room = nextRoom;
        roomRef.current = nextRoom;
        nextRoom.on(RoomEvent.TrackSubscribed, (track) => {
          if (!active || room !== nextRoom || !playerRef.current) return;
          const element = track.attach();
          element.autoplay = true;
          if (element instanceof HTMLVideoElement) {
            element.playsInline = true;
            element.controls = true;
          }
          if (element instanceof HTMLMediaElement) {
            void element.play().catch(() => {
              setAudioNeedsGesture(true);
              setErrorMessage('Tap Enable audio to hear the live programme.');
            });
          }
          playerRef.current.appendChild(element);
          attachedTracks.add(track);
        });
        nextRoom.on(RoomEvent.TrackUnsubscribed, (track) => {
          track.detach().forEach((element) => element.remove());
          attachedTracks.delete(track);
        });
        nextRoom.on(RoomEvent.Reconnecting, () => {
          if (active && room === nextRoom) setViewerStatus('reconnecting');
        });
        nextRoom.on(RoomEvent.Reconnected, () => {
          if (active && room === nextRoom) {
            setViewerStatus('live');
            setErrorMessage('');
            retryDelay = 1000;
          }
        });
        nextRoom.on(RoomEvent.Disconnected, () => {
          if (!active || room !== nextRoom) return;
          room = null;
          if (roomRef.current === nextRoom) roomRef.current = null;
          setViewerStatus('reconnecting');
          setErrorMessage('The live connection ended; reconnecting automatically.');
          scheduleAttempt(retryDelay);
          retryDelay = Math.min(retryDelay * 2, 30000);
        });
        step = 'LiveKit connection';
        await nextRoom.connect(credentials.url, credentials.token);
        if (active && room === nextRoom) {
          setViewerStatus('live');
          setErrorMessage('');
          retryDelay = 1000;
          scheduleAttempt(12000);
        }
      } catch (error) {
        if (active) {
          if (room) releaseRoom(room);
          if (step !== 'broadcast status request') setViewerStatus('reconnecting');
          const failureContext = step === 'broadcast status request'
            ? 'Viewer status request'
            : `Viewer setup during ${step}`;
          setErrorMessage(
            `${failureContext} failed; retrying automatically: ${
              error instanceof Error ? error.message : 'Could not connect to the live programme.'
            }`,
          );
          scheduleAttempt(retryDelay);
          retryDelay = Math.min(retryDelay * 2, 30000);
        }
      } finally {
        attemptInProgress = false;
      }
    };

    const viewerStatusForRoom = (currentRoom: Room): ViewerStatus =>
      currentRoom === roomRef.current && currentRoom.state === 'connected' ? 'live' : 'reconnecting';

    void connect();

    return () => {
      active = false;
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      for (const track of attachedTracks) {
        track.detach().forEach((element) => element.remove());
      }
      attachedTracks.clear();
      const currentRoom = room;
      room = null;
      if (currentRoom) {
        if (roomRef.current === currentRoom) roomRef.current = null;
        currentRoom.disconnect();
      } else {
        roomRef.current = null;
      }
    };
  }, []);

  const enableAudio = async () => {
    try {
      await roomRef.current?.startAudio();
      const mediaElements = playerRef.current?.querySelectorAll('audio, video');
      const playableElements = Array.from(mediaElements ?? []).filter(
        (element): element is HTMLMediaElement => element instanceof HTMLMediaElement,
      );
      await Promise.all(playableElements.map((element) => element.play()));
      setAudioNeedsGesture(false);
      setErrorMessage('');
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Audio playback could not be enabled.');
    }
  };

  return (
    <div className="live-broadcast-overlay" role="dialog" aria-modal="true" aria-label="Live broadcast">
      <header className="live-broadcast-overlay-header">
        <span className={`live-broadcast-status ${viewerStatus === 'live' ? 'is-live' : ''}`}>
          {viewerStatus === 'checking'
            ? 'CHECKING STATUS'
            : viewerStatus === 'connecting'
              ? 'CONNECTING'
              : viewerStatus === 'reconnecting'
                ? 'RECONNECTING'
                : viewerStatus === 'live' ? 'LIVE' : 'OFFLINE'}
        </span>
        <button type="button" onClick={onClose}>Back to REVELA</button>
      </header>
      <main className="live-broadcast-viewer-content">
        <div className="live-broadcast-player" ref={playerRef}>
          {(viewerStatus === 'checking' || viewerStatus === 'connecting') && <p>Connecting to REVELA Live…</p>}
          {viewerStatus === 'reconnecting' && <p>Reconnecting to REVELA Live…</p>}
          {errorMessage && <p role="alert">{errorMessage}</p>}
          {audioNeedsGesture && (
            <button className="live-broadcast-enable-audio" type="button" onClick={() => void enableAudio()}>
              Enable audio
            </button>
          )}
        </div>
        <h1>{broadcast?.title || 'REVELA Live'}</h1>
        <p>{broadcast?.description}</p>
        <p>
          {viewerStatus === 'live' ? 'LIVE' : viewerStatus === 'offline' ? 'OFFLINE' : 'CONNECTING'}
          {broadcast?.viewer_count === null || broadcast?.viewer_count === undefined
            ? ''
            : ` · ${broadcast.viewer_count} watching`}
        </p>
      </main>
    </div>
  );
}
