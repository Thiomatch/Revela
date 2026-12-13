import {
  createClient,
  type SupabaseClient,
} from 'npm:@supabase/supabase-js@2.117.2';
import { AccessToken, RoomServiceClient } from 'npm:livekit-server-sdk@2.9.6';

const ROOM_NAME = 'revela-live';
const BROADCASTER_IDENTITY = 'revela-broadcaster';
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

type BroadcastAction =
  | 'status'
  | 'join'
  | 'publisher-token'
  | 'heartbeat'
  | 'start'
  | 'end';
type BroadcastState = {
  is_live: boolean;
  title: string;
  description: string;
  started_at: string | null;
  updated_at: string;
};

class MissingEnvironmentError extends Error {
  constructor(readonly setting: string) {
    super(`Missing required Edge Function secret: ${setting}`);
    this.name = 'MissingEnvironmentError';
  }
}

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function requiredEnvironment(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new MissingEnvironmentError(name);
  return value;
}

function getLiveKitConfig() {
  const configuredUrl = requiredEnvironment('LIVEKIT_URL').trim();
  let liveKitUrl: URL;
  try {
    liveKitUrl = new URL(configuredUrl);
  } catch {
    throw new Error(
      'Invalid LIVEKIT_URL configuration: set an absolute LiveKit WebSocket endpoint using wss://.',
    );
  }
  if (
    liveKitUrl.protocol !== 'wss:' || !liveKitUrl.hostname ||
    liveKitUrl.username || liveKitUrl.password
  ) {
    throw new Error(
      'Invalid LIVEKIT_URL configuration: set an absolute LiveKit WebSocket endpoint using wss://.',
    );
  }
  const url = liveKitUrl.toString();
  const apiKey = requiredEnvironment('LIVEKIT_API_KEY');
  const apiSecret = requiredEnvironment('LIVEKIT_API_SECRET');
  return {
    url,
    apiKey,
    apiSecret,
    roomService: getRoomServiceClient(url, apiKey, apiSecret),
  };
}

function safeDiagnosticMessage(message: string): string {
  let safeMessage = message;
  for (
    const name of [
      'SUPABASE_ANON_KEY',
      'SUPABASE_SERVICE_ROLE_KEY',
      'LIVEKIT_API_KEY',
      'LIVEKIT_API_SECRET',
    ]
  ) {
    const secret = Deno.env.get(name);
    if (secret) safeMessage = safeMessage.replaceAll(secret, '[redacted]');
  }
  return safeMessage
    .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(
      /\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
      '[redacted token]',
    )
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[redacted email]')
    .replace(/\b(?:https?|wss?):\/\/\S+/gi, '[redacted URL]')
    .replace(/[\r\n\t]+/g, ' ')
    .slice(0, 300);
}

function getRoomServiceClient(
  serverUrl: string,
  apiKey: string,
  apiSecret: string,
): RoomServiceClient {
  const httpUrl = serverUrl.replace(/^wss:/i, 'https:').replace(
    /^ws:/i,
    'http:',
  );
  return new RoomServiceClient(httpUrl, apiKey, apiSecret);
}

async function getBroadcastState(
  serviceClient: SupabaseClient<any>,
): Promise<BroadcastState> {
  const { data, error } = await serviceClient
    .from('revela_live_broadcast')
    .select('is_live, title, description, started_at, updated_at')
    .eq('id', 1)
    .single();
  if (error) throw error;
  return data as BroadcastState;
}

async function endStaleBroadcast(
  serviceClient: SupabaseClient<any>,
  state: BroadcastState,
): Promise<boolean> {
  const { data, error } = await serviceClient
    .from('revela_live_broadcast')
    .update({
      is_live: false,
      started_at: null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', 1)
    .eq('is_live', true)
    .eq('updated_at', state.updated_at)
    .select('id')
    .maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed.' }, 405);
  }

  let parsedBody: unknown;
  try {
    parsedBody = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid request body.' }, 400);
  }
  if (
    typeof parsedBody !== 'object' || parsedBody === null ||
    Array.isArray(parsedBody)
  ) {
    return jsonResponse({ error: 'Invalid request body.' }, 400);
  }
  const body = parsedBody as {
    action?: unknown;
    title?: unknown;
    description?: unknown;
  };
  const action = body.action as BroadcastAction | undefined;
  if (
    !['status', 'join', 'publisher-token', 'heartbeat', 'start', 'end']
      .includes(action ?? '')
  ) {
    return jsonResponse({ error: 'Unsupported broadcast action.' }, 400);
  }

  const diagnosticId = crypto.randomUUID();
  let stage = 'supabase_configuration';
  try {
    const supabaseUrl = requiredEnvironment('SUPABASE_URL');
    const serviceRoleKey = requiredEnvironment('SUPABASE_SERVICE_ROLE_KEY');
    const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    if (action === 'status') {
      stage = 'broadcast_status_database_read';
      let state = await getBroadcastState(serviceClient);
      let viewerCount: number | null = null;
      if (state.is_live) {
        stage = 'livekit_room_status';
        const { roomService } = getLiveKitConfig();
        const heartbeatIsStale =
          Date.now() - Date.parse(state.updated_at) > 90_000;
        const rooms = await roomService.listRooms([ROOM_NAME]);
        if (rooms.length > 0) {
          const participants = await roomService.listParticipants(ROOM_NAME);
          const broadcasterIsConnected = participants.some((participant) =>
            participant.identity === BROADCASTER_IDENTITY
          );
          if (!broadcasterIsConnected && heartbeatIsStale) {
            if (await endStaleBroadcast(serviceClient, state)) {
              await roomService.deleteRoom(ROOM_NAME);
              state = { ...state, is_live: false, started_at: null };
              viewerCount = 0;
            } else {
              state = await getBroadcastState(serviceClient);
              viewerCount = state.is_live
                ? participants.filter((participant) =>
                  participant.identity !== BROADCASTER_IDENTITY
                ).length
                : 0;
            }
          } else {
            viewerCount = participants.filter((participant) =>
              participant.identity !== BROADCASTER_IDENTITY
            ).length;
          }
        } else if (heartbeatIsStale) {
          if (await endStaleBroadcast(serviceClient, state)) {
            state = { ...state, is_live: false, started_at: null };
            viewerCount = 0;
          } else {
            state = await getBroadcastState(serviceClient);
            viewerCount = 0;
          }
        } else {
          viewerCount = 0;
        }
      } else {
        viewerCount = 0;
      }
      return jsonResponse({ ...state, viewer_count: viewerCount });
    }

    if (action === 'join') {
      stage = 'broadcast_status_database_read';
      const state = await getBroadcastState(serviceClient);
      if (!state.is_live) {
        return jsonResponse(
          { error: 'There is no live broadcast right now.' },
          409,
        );
      }

      stage = 'livekit_viewer_token';
      const { url, apiKey, apiSecret } = getLiveKitConfig();
      const token = new AccessToken(apiKey, apiSecret, {
        identity: `viewer-${crypto.randomUUID()}`,
        ttl: 60 * 60,
      });
      token.addGrant({
        roomJoin: true,
        room: ROOM_NAME,
        canPublish: false,
        canSubscribe: true,
        canPublishData: false,
      });
      return jsonResponse({ url, token: await token.toJwt() });
    }

    stage = 'administrator_authentication';
    const supabaseAnonKey = requiredEnvironment('SUPABASE_ANON_KEY');
    const authorization = request.headers.get('Authorization');
    if (!authorization) {
      return jsonResponse({ error: 'Administrator sign-in is required.' }, 401);
    }
    const authClient = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: authData, error: authError } = await authClient.auth
      .getUser();
    if (authError || !authData.user) {
      return jsonResponse({ error: 'Administrator sign-in is required.' }, 401);
    }
    if (authData.user.app_metadata?.revela_agreement_admin !== true) {
      return jsonResponse({ error: 'Administrator access required.' }, 403);
    }

    if (action === 'publisher-token') {
      stage = 'livekit_publisher_token';
      const { url, apiKey, apiSecret } = getLiveKitConfig();
      const token = new AccessToken(apiKey, apiSecret, {
        identity: BROADCASTER_IDENTITY,
        name: 'REVELA Broadcast Studio',
        ttl: 60 * 10,
      });
      token.addGrant({
        roomJoin: true,
        room: ROOM_NAME,
        canPublish: true,
        canSubscribe: false,
        canPublishData: false,
      });
      return jsonResponse({ url, token: await token.toJwt() });
    }

    if (action === 'heartbeat') {
      stage = 'broadcast_heartbeat_database_update';
      const { data, error } = await serviceClient
        .from('revela_live_broadcast')
        .update({ updated_at: new Date().toISOString() })
        .eq('id', 1)
        .eq('is_live', true)
        .select('is_live')
        .maybeSingle();
      if (error) throw error;
      if (!data) {
        return jsonResponse({
          error: 'There is no active broadcast to keep alive.',
        }, 409);
      }
      return jsonResponse({ is_live: true });
    }

    if (action === 'start') {
      if (
        typeof body.title !== 'string' || !body.title.trim() ||
        body.title.trim().length > 140
      ) {
        return jsonResponse({
          error: 'Programme title must be between 1 and 140 characters.',
        }, 400);
      }
      if (
        typeof body.description !== 'string' || body.description.length > 2000
      ) {
        return jsonResponse({
          error: 'Programme description must be 2000 characters or fewer.',
        }, 400);
      }
      stage = 'livekit_room_validation';
      const { roomService } = getLiveKitConfig();
      const rooms = await roomService.listRooms([ROOM_NAME]);
      if (rooms.length === 0) {
        return jsonResponse({
          error:
            'Connect the broadcaster to LiveKit before starting the programme.',
        }, 409);
      }
      const participants = await roomService.listParticipants(ROOM_NAME);
      if (
        !participants.some((participant) =>
          participant.identity === BROADCASTER_IDENTITY
        )
      ) {
        return jsonResponse({
          error: 'The broadcaster is not connected to LiveKit.',
        }, 409);
      }
      stage = 'broadcast_start_database_update';
      const { data, error } = await serviceClient
        .from('revela_live_broadcast')
        .update({
          is_live: true,
          title: body.title.trim(),
          description: body.description.trim(),
          started_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', 1)
        .select('is_live, title, description, started_at')
        .single();
      if (error) throw error;
      return jsonResponse(data as Record<string, unknown>);
    }

    if (action === 'end') {
      stage = 'livekit_room_termination';
      const { roomService } = getLiveKitConfig();
      const rooms = await roomService.listRooms([ROOM_NAME]);
      if (rooms.length > 0) await roomService.deleteRoom(ROOM_NAME);
      stage = 'broadcast_end_database_update';
      const { error } = await serviceClient
        .from('revela_live_broadcast')
        .update({
          is_live: false,
          started_at: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', 1);
      if (error) throw error;
      return jsonResponse({ is_live: false, viewer_count: 0 });
    }

    return jsonResponse({ error: 'Unsupported broadcast action.' }, 400);
  } catch (error) {
    const message = safeDiagnosticMessage(
      error instanceof Error ? error.message : 'Unexpected server error.',
    );
    console.error('Live broadcast request failed', {
      diagnosticId,
      action,
      stage,
      errorType: error instanceof Error ? error.name : 'UnknownError',
      message,
    });
    return jsonResponse({
      error: error instanceof MissingEnvironmentError
        ? error.message
        : message ||
          'The live broadcast service is unavailable or not configured.',
      diagnostic_id: diagnosticId,
      stage,
    }, 500);
  }
});
