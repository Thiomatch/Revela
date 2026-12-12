import { FunctionsHttpError } from '@supabase/supabase-js';
import { supabase } from './supabaseClient';

export type LiveBroadcastState = {
  is_live: boolean;
  title: string;
  description: string;
  started_at: string | null;
  viewer_count: number | null;
};

type BroadcastResponse = Partial<LiveBroadcastState> & {
  url?: string;
  token?: string;
  error?: string;
  diagnostic_id?: string;
  stage?: string;
};

function redactDiagnosticMessage(message: string): string {
  return message
    .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[redacted token]')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[redacted email]')
    .replace(/\b(?:https?|wss?):\/\/\S+/gi, '[redacted URL]')
    .replace(/\b(api[_ -]?key|secret|password|token)\s*[:=]\s*["']?[^,\s"']+/gi, '$1=[redacted]')
    .replace(/[\r\n\t]+/g, ' ')
    .slice(0, 300);
}

export async function invokeLiveBroadcast(
  action: 'status' | 'join' | 'publisher-token' | 'heartbeat' | 'start' | 'end',
  details: { title?: string; description?: string } = {},
): Promise<BroadcastResponse> {
  const { data, error } = await supabase.functions.invoke<BroadcastResponse>('live-broadcast', {
    body: { action, ...details },
  });
  if (error) {
    if (error instanceof FunctionsHttpError && error.context instanceof Response) {
      const response = error.context;
      let responseBody: BroadcastResponse | null = null;
      try {
        responseBody = await response.clone().json() as BroadcastResponse;
      } catch {
        responseBody = null;
      }

      const message = redactDiagnosticMessage(
        typeof responseBody?.error === 'string'
          ? responseBody.error
          : response.statusText || 'The Edge Function returned an error response.',
      );
      const diagnosticId = responseBody?.diagnostic_id;
      const stage = responseBody?.stage;
      console.error('[live-broadcast] Request failed', {
        action,
        status: response.status,
        message,
        ...(typeof stage === 'string' ? { stage } : {}),
        ...(typeof diagnosticId === 'string' ? { diagnosticId } : {}),
      });
      throw new Error(
        `Broadcast ${action} failed (HTTP ${response.status}): ${message}`
        + (typeof stage === 'string' ? ` [stage ${stage}]` : '')
        + (typeof diagnosticId === 'string' ? ` [diagnostic ${diagnosticId}]` : ''),
      );
    }

    console.error('[live-broadcast] Request failed before an HTTP response', {
      action,
      errorType: error.name,
    });
    throw new Error(`Broadcast ${action} request failed before receiving an HTTP response.`);
  }
  if (data?.error) throw new Error(data.error);
  if (!data) throw new Error('The live broadcast service returned no response.');
  return data;
}
