import { useEffect, useState } from 'react';
import { invokeLiveBroadcast, type LiveBroadcastState } from './liveBroadcastApi';
import './LiveBroadcast.css';

type LiveBroadcastSectionProps = {
  onWatch: () => void;
};

export function LiveBroadcastSection({ onWatch }: LiveBroadcastSectionProps) {
  const [broadcast, setBroadcast] = useState<LiveBroadcastState | null>(null);
  const [errorMessage, setErrorMessage] = useState('');

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const state = await invokeLiveBroadcast('status');
        if (active) {
          setBroadcast({
            is_live: state.is_live === true,
            title: state.title ?? '',
            description: state.description ?? '',
            started_at: state.started_at ?? null,
            viewer_count: state.viewer_count ?? null,
          });
          setErrorMessage('');
        }
      } catch (error) {
        if (active) setErrorMessage(error instanceof Error ? error.message : 'Live status is unavailable.');
      }
    };

    void refresh();
    const timer = window.setInterval(() => void refresh(), 12000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  return (
    <section className="live-broadcast-section" aria-label="REVELA live broadcast">
      <div className="live-broadcast-card">
        <div className="live-broadcast-copy">
          <span className={`live-broadcast-status ${broadcast?.is_live ? 'is-live' : ''}`}>
            {broadcast?.is_live ? 'LIVE NOW' : 'REVELA LIVE'}
          </span>
          <h2>{broadcast?.is_live ? broadcast.title || 'Live programme' : 'Live Broadcast'}</h2>
          <p>
            {errorMessage
              ? `Broadcast status unavailable: ${errorMessage}`
              : broadcast?.is_live
                ? `${broadcast.description || 'Watch the live programme now.'}${broadcast.viewer_count === null ? '' : ` · ${broadcast.viewer_count} watching`}`
                : 'No live programme at the moment. Check back soon.'}
          </p>
        </div>
        <button className="live-broadcast-watch" type="button" disabled={!broadcast?.is_live} onClick={onWatch}>
          WATCH LIVE
        </button>
      </div>
    </section>
  );
}
