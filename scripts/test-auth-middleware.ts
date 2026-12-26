// Run: npx ts-node scripts/test-auth-middleware.ts (no database needed)
import assert from 'assert';
import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = 'test-secret';
import User from '../src/models/User';

const dbError = Object.assign(new Error('db down'), { name: 'MongoNetworkError' });
const sign = (expiresIn: number) => jwt.sign({ id: 'u1' }, 'test-secret', { expiresIn });

async function main() {
  // Loaded here so the middleware reads the test JWT_SECRET.
  const { authenticate } = await import('../src/middleware/auth.middleware');

  const run = async (token: string | undefined, findById: () => Promise<unknown>) => {
    (User as any).findById = findById;
    const result: { status?: number; nextArgs?: unknown[] } = {};
    const res = { status: (code: number) => ((result.status = code), { send: () => undefined }) };
    const req = { header: () => (token ? `Bearer ${token}` : undefined) };
    await authenticate(req as any, res as any, (...args: unknown[]) => { result.nextArgs = args; });
    return result;
  };
  const found = async () => ({ id: 'u1' });

  assert.deepStrictEqual(await run(sign(60), found), { nextArgs: [] }, 'valid token passes');
  assert.deepStrictEqual(await run(undefined, found), { status: 401 }, 'missing token');
  assert.deepStrictEqual(await run('garbage', found), { status: 401 }, 'bad token');
  assert.deepStrictEqual(await run(sign(-60), found), { status: 401 }, 'expired token');
  assert.deepStrictEqual(await run(sign(60), async () => null), { status: 401 }, 'unknown user');
  assert.deepStrictEqual(
    await run(sign(60), async () => { throw dbError; }),
    { nextArgs: [dbError] },
    'a database error must not look like a sign-out'
  );
  console.log('auth middleware: all checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
