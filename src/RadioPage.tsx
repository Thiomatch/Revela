import './RadioPage.css';
import { useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  hideBottomBanner,
  registerBannerAdListeners,
  showBottomBanner,
} from './admob';

type RadioPageProps = {
  onClose: () => void;
};

const CASTER_FM_WIDGET_SCRIPT_URL = 'https://cdn.cloud.caster.fm/widgets/embed.js';
const CASTER_FM_LOAD_TIMEOUT_MS = 20_000;

type PlayerStatus = 'loading' | 'ready' | 'error';

declare global {
  interface Window {
    casterfmWidgetsRescan?: () => void;
  }
}

let casterFmScriptPromise: Promise<void> | null = null;
let activeRadioBannerMounts = 0;

function loadCasterFmWidgetScript(): Promise<void> {
  if (typeof window.casterfmWidgetsRescan === 'function') {
    return Promise.resolve();
  }

  if (casterFmScriptPromise) {
    return casterFmScriptPromise;
  }

  const existingScript = document.querySelector<HTMLScriptElement>(
      `script[src="${CASTER_FM_WIDGET_SCRIPT_URL}"]`,
  );
  const script = existingScript ?? document.createElement('script');

  casterFmScriptPromise = new Promise((resolve, reject) => {
    let settled = false;
    let timeoutId = 0;

    const cleanup = () => {
      window.clearTimeout(timeoutId);
      script.removeEventListener('load', handleLoad);
      script.removeEventListener('error', handleError);
    };

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      script.remove();
      casterFmScriptPromise = null;
      reject(error);
    };

    const handleLoad = () => {
      if (typeof window.casterfmWidgetsRescan !== 'function') {
        fail(new Error('Caster.fm widget script did not initialize.'));
        return;
      }

      settled = true;
      script.dataset.casterFmLoaded = 'true';
      cleanup();
      resolve();
    };

    const handleError = () => {
      fail(new Error('Caster.fm widget script could not be loaded.'));
    };

    script.addEventListener('load', handleLoad);
    script.addEventListener('error', handleError);
    timeoutId = window.setTimeout(() => {
      fail(new Error('Caster.fm widget script loading timed out.'));
    }, CASTER_FM_LOAD_TIMEOUT_MS);

    if (existingScript?.dataset.casterFmLoaded === 'true') {
      fail(new Error('Caster.fm widget script did not initialize.'));
      return;
    }

    if (!existingScript) {
      script.src = CASTER_FM_WIDGET_SCRIPT_URL;
      script.async = true;
      document.body.appendChild(script);
    }
  });

  return casterFmScriptPromise;
}

export default function RadioPage({ onClose }: RadioPageProps) {
  const casterFmContainerRef = useRef<HTMLDivElement>(null);
  const [playerAttempt, setPlayerAttempt] = useState(0);
  const [playerStatus, setPlayerStatus] = useState<PlayerStatus>('loading');

  useEffect(() => {
    const previousTitle = document.title;
    document.title = 'DELSU FM 103.7 | Listen Live | REVELA';

    return () => {
      document.title = previousTitle;
    };
  }, []);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;

    let cancelled = false;
    let removeBannerListeners: (() => void) | undefined;
    activeRadioBannerMounts += 1;

    const showRadioBanner = async () => {
      try {
        const cleanupListeners = await registerBannerAdListeners(
          () => console.info('Radio AdMob banner loaded'),
          (error) => console.error('Radio AdMob banner failed to load:', error),
        );
        if (cancelled) {
          cleanupListeners();
          return;
        }
        removeBannerListeners = cleanupListeners;

        await showBottomBanner();
        if (cancelled && activeRadioBannerMounts === 0) {
          await hideBottomBanner();
        }
      } catch (error) {
        if (!cancelled) {
          console.error('Could not show the radio AdMob banner:', error);
        }
      }
    };

    void showRadioBanner();

    return () => {
      cancelled = true;
      activeRadioBannerMounts = Math.max(0, activeRadioBannerMounts - 1);
      removeBannerListeners?.();
      window.setTimeout(() => {
        if (activeRadioBannerMounts !== 0) return;
        void hideBottomBanner().catch((error: unknown) => {
          console.error('Could not hide the radio AdMob banner:', error);
        });
      }, 0);
    };
  }, []);

  useEffect(() => {
    const container = casterFmContainerRef.current;
    if (!container) return;

    let cancelled = false;
    let iframeLoaded = false;
    let playerIframe: HTMLIFrameElement | null = null;
    const loadTimeoutId = window.setTimeout(() => {
      if (!iframeLoaded && !cancelled) {
        setPlayerStatus('error');
      }
    }, CASTER_FM_LOAD_TIMEOUT_MS);

    const handleIframeLoad = () => {
      iframeLoaded = true;
      window.clearTimeout(loadTimeoutId);
      if (!cancelled) {
        setPlayerStatus('ready');
      }
    };

    const handleIframeError = () => {
      window.clearTimeout(loadTimeoutId);
      if (!cancelled) {
        setPlayerStatus('error');
      }
    };

    const observePlayerIframe = () => {
      const iframe = container.querySelector<HTMLIFrameElement>('iframe');
      if (!iframe || iframe === playerIframe) return;

      playerIframe = iframe;
      iframe.addEventListener('load', handleIframeLoad, { once: true });
      iframe.addEventListener('error', handleIframeError, { once: true });
    };

    const observer = new MutationObserver(observePlayerIframe);
    observer.observe(container, { childList: true });
    observePlayerIframe();

    const widgetScriptWasLoaded = typeof window.casterfmWidgetsRescan === 'function';

    if (widgetScriptWasLoaded) {
      try {
        window.casterfmWidgetsRescan?.();
      } catch (error) {
        console.error('Caster.fm widget could not be initialized.', error);
        setPlayerStatus('error');
      }
    } else {
      void loadCasterFmWidgetScript().catch((error: unknown) => {
        if (!cancelled) {
          console.error(error);
          setPlayerStatus('error');
        }
      });
    }

    return () => {
      cancelled = true;
      observer.disconnect();
      window.clearTimeout(loadTimeoutId);
    };
  }, [playerAttempt]);

  const retryPlayer = () => {
    setPlayerStatus('loading');
    setPlayerAttempt((attempt) => attempt + 1);
  };

  return (
    <div className={`radio-page${Capacitor.isNativePlatform() ? ' radio-page-native-ad' : ''}`}>
      <header className="radio-page-header">
        <button className="radio-back-button" type="button" onClick={onClose}>
          <svg aria-hidden="true" viewBox="0 0 24 24">
            <path d="m15 18-6-6 6-6" />
          </svg>
          <span>Back to REVELA</span>
        </button>
        <span className="radio-header-brand">REVELA</span>
      </header>

      <main className="radio-page-content">
        <aside className="radio-ad-placement radio-ad-placement-top" aria-label="Top advertisement">
          <div className="radio-ad-placement-heading">
            <span>ADVERTISEMENT</span>
            <span>SPONSORED</span>
          </div>
          <div className="radio-ad-placement-placeholder">
            <p>Top banner advertisement</p>
            <span>Reserved for an approved advertising provider.</span>
          </div>
        </aside>

        <section className="radio-intro" aria-labelledby="radio-title">
          <div className="radio-live-indicator">
            <span aria-hidden="true" />
            LIVE
          </div>
          <p className="radio-station-label">DELTA STATE UNIVERSITY RADIO</p>
          <h1 id="radio-title">DELSU FM <span>103.7</span></h1>
          <p className="radio-description">
            The official DELSU FM online listening experience. Tune in and listen live wherever you are.
          </p>
        </section>

        <section className="radio-player-section" aria-label="DELSU FM live player">
          <div className="radio-player-frame">
            <div
              key={playerAttempt}
              ref={casterFmContainerRef}
              data-type="newStreamPlayer"
              data-publicToken="8c262061-3c13-44c1-9e0c-76aa5589e937"
              data-theme="light"
              data-color="e81e4d"
              data-channelId="a36a4fab-04e7-492d-a3a8-30b2f7990373"
              data-rendered="false"
              className="cstrEmbed"
            >
              <a href="https://www.caster.fm">Shoutcast Hosting</a>
              <a href="https://www.caster.fm">Stream Hosting</a>
              <a href="https://www.caster.fm">Radio Server Hosting</a>
            </div>
          </div>
          <div
            className={`radio-player-status radio-player-status-${playerStatus}`}
            role="status"
            aria-live="polite"
          >
            <span>
              {playerStatus === 'loading' && 'Loading DELSU FM player…'}
              {playerStatus === 'ready' && 'Player ready. Use its controls to play or pause.'}
              {playerStatus === 'error' && 'The player could not be loaded.'}
            </span>
            {playerStatus === 'error' && (
              <button className="radio-player-retry" type="button" onClick={retryPlayer}>
                Retry player
              </button>
            )}
          </div>
          <p className="radio-player-caption">
            Playback and play/pause status are handled by the Caster.fm player controls.
          </p>
        </section>

        <section className="radio-advertisement" aria-labelledby="radio-advertisement-title">
          <div className="radio-advertisement-heading">
            <span id="radio-advertisement-title">ADVERTISEMENT</span>
            <span className="radio-advertisement-label">SPONSORED</span>
          </div>
          <div className="radio-advertisement-placeholder">
            <p>Advertisement space</p>
            <span>This area is reserved for a future sponsor or ad provider.</span>
          </div>
        </section>

        <aside className="radio-ad-placement radio-ad-placement-bottom" aria-label="Bottom advertisement">
          <div className="radio-ad-placement-heading">
            <span>ADVERTISEMENT</span>
            <span>SPONSORED</span>
          </div>
          <div className="radio-ad-placement-placeholder">
            <p>Bottom advertisement</p>
            <span>Reserved for an approved advertising provider.</span>
          </div>
        </aside>
      </main>
    </div>
  );
}
