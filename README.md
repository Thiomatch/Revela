# React + TypeScript + Vite

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react/README.md) uses [Babel](https://babeljs.io/) for Fast Refresh
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react-swc) uses [SWC](https://swc.rs/) for Fast Refresh

## Expanding the ESLint configuration

If you are developing a production application, we recommend updating the configuration to enable type aware lint rules:

- Configure the top-level `parserOptions` property like this:

```js
export default {
  // other rules...
  parserOptions: {
    ecmaVersion: 'latest',
    sourceType: 'module',
    project: ['./tsconfig.json', './tsconfig.node.json'],
    tsconfigRootDir: __dirname,
  },
}
```

- Replace `plugin:@typescript-eslint/recommended` to `plugin:@typescript-eslint/recommended-type-checked` or `plugin:@typescript-eslint/strict-type-checked`
- Optionally add `plugin:@typescript-eslint/stylistic-type-checked`
- Install [eslint-plugin-react](https://github.com/jsx-eslint/eslint-plugin-react) and add `plugin:react/recommended` & `plugin:react/jsx-runtime` to the `extends` list

## Work With Us

The Work With Us agreement feature uses this project's existing Supabase Auth, Postgres, and private Supabase Storage. Agreement PDFs are generated with jsPDF, uploaded to the private `revela-agreements` bucket, and served through one-hour signed HTTPS download URLs. Capacitor Android opens the HTTPS URL directly; no Edge Function or service-role key is required.

1. Apply `supabase/migrations/20261118090000_work_with_us_agreements.sql`, `supabase/migrations/20261118184000_allow_client_generated_agreement_pdfs.sql`, and `supabase/migrations/20261119073000_work_with_us_pdf_storage.sql` in order using the SQL Editor. The second migration removes the server-PDF prerequisite from administrator approval. The third migration enables owner/admin PDF uploads and adds the protected RPC for attaching storage paths. This repository does not currently have a configured Supabase CLI migration workflow.
2. Grant the REVELA agreement administrator claim from a trusted server using Supabase's Auth Admin API: set `app_metadata.revela_agreement_admin` to `true` for the authorized account. Never set this claim from the client or ordinary user metadata. The administrator must sign in again to refresh the claim.

Applicants sign in or create an account through the existing Supabase Auth provider. The main app's existing registration modal stores a local profile only; it is not an authenticated account and cannot securely submit or retrieve agreements.

The migrations create an immutable version 1.0 agreement snapshot, RLS-protected applicant/admin records, audit events, and the private `revela-agreements` bucket. Submissions upload their applicant PDF, and accepted agreements upload a final administrator-signed PDF. The private bucket policies restrict access to the applicant and authorized administrators.

## Live Broadcasting

Live video uses LiveKit WebRTC. The existing React/Vite player and Capacitor Android app remain in place; the Broadcast Studio is an additional page, and the viewer is an overlay so leaving it does not replace the movie player.

### Supabase setup

1. Apply `supabase/migrations/20261204210000_live_broadcast.sql` in the Supabase SQL Editor. The broadcast status table is publicly readable, but browser clients cannot write it.
2. Set these Edge Function secrets in Supabase:
   - `LIVEKIT_URL`: the LiveKit WebSocket URL (`wss://...`).
   - `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET`: credentials from the LiveKit project. Keep the secret only in Edge Function secrets.
   Supabase supplies `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` to Edge Functions.
3. Deploy the `live-broadcast` Edge Function with gateway JWT verification disabled (viewer status and viewer tokens are public; administrator actions verify the user and claim inside the function): `supabase functions deploy live-broadcast --no-verify-jwt`.
4. Grant the authorized existing administrator `app_metadata.revela_agreement_admin = true` through Supabase Auth Admin API from a trusted server. This is the existing server-managed claim used by Work With Us administration; do not set it in browser code or ordinary `user_metadata`. Have the administrator sign out and back in after changing the claim.

### LiveKit and device setup

Create a LiveKit Cloud project or deploy a LiveKit server and configure its URL and API credentials above. For self-hosting, provide publicly reachable TLS signaling and WebRTC media connectivity, including TURN/TLS fallback for networks that block UDP. LiveKit usage and network transfer may incur service charges.

For shareable viewer links, set the Vite build variable `VITE_PUBLIC_APP_URL` to the public REVELA application URL (for example, `https://revela-nine.vercel.app`). Production builds fall back to that URL when the variable is unset; local development uses the current origin so localhost links continue working locally. This is a public URL, not a secret.

Open REVELA over HTTPS in a desktop browser that supports `getUserMedia` (for example, current Chrome or Edge), connect the mixer’s USB/capture output, grant camera and microphone permission, select the capture device and audio input, and preview before going live. Browser media capture does not work on an insecure origin. Viewers can watch in supported modern browsers and the Android app’s system WebView; Android playback also requires the deployed web app and LiveKit endpoint to be reachable over HTTPS/WSS.

The studio monitors the selected microphone input level; it does not play that input through laptop speakers, avoiding audio feedback. LiveKit handles WebRTC delivery and reconnection. An administrator-only heartbeat preserves a broadcast during brief reconnects; after 90 seconds without that heartbeat, viewer status checks close a stale room. END LIVE closes the LiveKit room and disconnects its viewers. The Android app itself is a viewer; connect the mixer to the laptop running the desktop browser for broadcasting.
