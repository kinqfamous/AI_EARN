import { isGeminiRetryableStatus } from '@/lib/chat/gemini-fetch';

export type GeminiDiagnostic = {
  code: string;
  kind: 'permanent' | 'transient' | 'unknown';
  httpStatus?: number;
  status?: string;
  message?: string;
  fieldViolations?: { field: string; description: string; reason?: string }[];
  reasons?: string[];
};

const networkCode = /^(?:ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET)$/;
const identifier = /^[A-Z][A-Z0-9_]{0,79}$/;
const fieldPath = /^[\w.\[\]-]{1,200}$/;

function safeText(value: unknown, apiKey: string): string {
  if (typeof value !== 'string') return '';
  return value.replaceAll(apiKey, '[redacted]')
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[redacted URL]')
    .replace(/\b(?:Bearer\s+[^\s,;]+|AIza[\w-]{20,}|sb_(?:secret|publishable)_[\w-]+|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/gi, '[redacted]')
    .replace(/\b(?:api[_ -]?key|authorization|password|token|secret)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '[redacted]')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .trim().slice(0, 1200);
}

export function geminiDiagnostic(error: unknown, apiKey: string): GeminiDiagnostic {
  const failure = error as {
    name?: string; status?: number; statusCode?: number; code?: string; cause?: { code?: string }; message?: string;
  } | null;
  const status = failure?.status ?? failure?.statusCode;
  if (typeof status !== 'number' || !Number.isInteger(status) || status < 400 || status > 599) {
    const cause = failure?.code ?? failure?.cause?.code ?? '';
    if (failure?.name === 'AbortError' || failure?.name === 'TimeoutError') return { code: 'timeout', kind: 'transient' };
    if (networkCode.test(cause)) return { code: cause.toLowerCase(), kind: 'transient' };
    return { code: 'request_failed', kind: 'unknown' };
  }
  const diagnostic: GeminiDiagnostic = {
    code: `http_${status}`, httpStatus: status,
    kind: isGeminiRetryableStatus(status) ? 'transient' : 'permanent',
  };
  if (!failure?.message || failure.message.length > 32_768) return diagnostic;
  try {
    // The SDK stores Google's JSON error envelope in ApiError.message.
    const { error: body } = JSON.parse(failure.message) ?? {};
    if (body?.code !== status || typeof body.status !== 'string' || !identifier.test(body.status)) return diagnostic;
    diagnostic.status = safeText(body.status, apiKey);
    diagnostic.message = safeText(body.message, apiKey);
    if (!Array.isArray(body.details)) return diagnostic;
    const violations = [];
    const reasons = [];
    for (const detail of body.details.slice(0, 10)) {
      if (detail?.['@type'] === 'type.googleapis.com/google.rpc.BadRequest' && Array.isArray(detail.fieldViolations)) {
        for (const entry of detail.fieldViolations.slice(0, 10)) {
          if (typeof entry?.field !== 'string' || !fieldPath.test(entry.field)) continue;
          const reason = typeof entry.reason === 'string' && identifier.test(entry.reason) ? safeText(entry.reason, apiKey) : undefined;
          violations.push({ field: safeText(entry.field, apiKey), description: safeText(entry.description, apiKey), reason });
        }
      }
      if (detail?.['@type'] === 'type.googleapis.com/google.rpc.ErrorInfo' && typeof detail.reason === 'string' && identifier.test(detail.reason)) {
        reasons.push(safeText(detail.reason, apiKey));
      }
    }
    if (violations.length) diagnostic.fieldViolations = violations.slice(0, 10);
    if (reasons.length) diagnostic.reasons = reasons;
  } catch { /* Intermediaries can return a non-JSON response. */ }
  return diagnostic;
}
