import { NextFunction, Response } from 'express';
import { AuthRequest } from './auth.middleware';
import { createAuditLog } from '../controllers/audit.controller';

// Admin areas whose writes had no audit entry (Internal Audit requirement).
// Appraisals, notch changes and leave-balance adjustments log themselves in their controllers.
const AUDITED_PREFIXES = [
  '/api/users',
  '/api/staff',
  '/api/roles',
  '/api/leave-requests',
  '/api/attendance/admin',
  '/api/attendance/entry',
  '/api/audit',
];
const SELF_LOGGED = /^\/api\/staff\/[^/]+\/notch/;
const SECRET_KEY = /password|token|secret/i;
const METHOD_ACTION: Record<string, string> = { POST: 'create', PUT: 'update', PATCH: 'update', DELETE: 'delete' };
const MAX_BODY_CHARS = 5000;

export const redactBody = (body: unknown): unknown => {
  if (Array.isArray(body)) return body.map(redactBody);
  if (body && typeof body === 'object') {
    return Object.fromEntries(
      Object.entries(body).map(([k, v]) => [k, SECRET_KEY.test(k) ? '[redacted]' : redactBody(v)])
    );
  }
  return body;
};

export const auditTrail = (req: AuthRequest, res: Response, next: NextFunction) => {
  const action = METHOD_ACTION[req.method];
  const path = req.originalUrl.split('?')[0];
  if (!action || SELF_LOGGED.test(path) || !AUDITED_PREFIXES.some((p) => path.startsWith(p))) return next();

  // Body is read now: some handlers mutate req.body before responding.
  const json = JSON.stringify(redactBody(req.body ?? {}));
  const body = json.length > MAX_BODY_CHARS ? { keys: Object.keys(req.body ?? {}), truncated: true } : JSON.parse(json);

  res.on('finish', () => {
    // req.user is set by the route's own authenticate; unauthenticated or failed calls are not logged.
    if (!req.user || res.statusCode >= 400) return;
    const segments = path.split('/').filter(Boolean); // ['api', 'staff', '<id>', ...]
    void createAuditLog(
      req.user._id.toString(),
      action,
      segments[1],
      segments[2] ?? '-',
      `${req.method} ${path}`,
      undefined,
      { method: req.method, path, body, status: res.statusCode }
    );
  });
  next();
};
