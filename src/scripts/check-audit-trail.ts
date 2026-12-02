// Self-check for the audit-trail middleware: ts-node src/scripts/check-audit-trail.ts
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { auditTrail, redactBody } from '../middleware/audit-trail.middleware';

assert.deepEqual(
  redactBody({ email: 'a@b.c', password: 'x', nested: [{ accessToken: 't', role: 'auditor' }] }),
  { email: 'a@b.c', password: '[redacted]', nested: [{ accessToken: '[redacted]', role: 'auditor' }] }
);

// Returns true when the middleware attached a finish listener (i.e. the request will be audited).
const audits = (method: string, originalUrl: string) => {
  const res = new EventEmitter();
  let called = false;
  auditTrail({ method, originalUrl, body: {} } as any, res as any, () => { called = true; });
  assert.ok(called, 'next() must always be called');
  return res.listenerCount('finish') > 0;
};

assert.equal(audits('PATCH', '/api/staff/123'), true);
assert.equal(audits('PUT', '/api/roles/1?x=1'), true);
assert.equal(audits('DELETE', '/api/audit'), true);
assert.equal(audits('PUT', '/api/attendance/admin/settings'), true);
assert.equal(audits('GET', '/api/staff'), false); // reads are not logged
assert.equal(audits('POST', '/api/attendance/check-in'), false); // employee clock-ins are the data, not admin changes
assert.equal(audits('PATCH', '/api/staff/123/notch'), false); // already logged by its controller
assert.equal(audits('POST', '/api/appraisals'), false); // already logged by its controller

console.log('audit-trail self-check passed');
