import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt } from 'drizzle-orm';
import { getDb } from './db';
import { memberships, sessions, users, workspaces } from './schema';

export type Role = 'Admin' | 'Member' | 'Viewer';
type Tx = Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0];
import { AccessError } from './access-error';
export { AccessError } from './access-error';
import { publicOrigin } from './runtime-origin';
import { checkIdentity } from './managed-identity';
export function sameOrigin(request: Request) {
  const origin = request.headers.get('origin');
  // The managed proxy may address Next over internal HTTP. Authority comes
  // from the provisioned public origin, never caller/proxy-forwarded headers.
  if (!origin || origin !== publicOrigin()) throw new AccessError('Invalid request origin.', 403);
}
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
export async function newSession(userId: string, authTime: number) {
  const token = randomBytes(32).toString('base64url');
  await getDb().insert(sessions).values({ userId, authTime, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 14 * 86400_000) });
  return token;
}
export function sessionCookie(request: Request, token: string, remove = false) {
  const secure = new URL(publicOrigin()).protocol === 'https:';
  return `ledger_session=${remove ? '' : token}; Path=/; HttpOnly; SameSite=Lax; ${secure ? 'Secure; ' : ''}Max-Age=${remove ? 0 : 14 * 86400}`;
}
export function tokenFrom(request: Request) {
  return request.headers.get('cookie')?.split(';').map(x => x.trim()).find(x => x.startsWith('ledger_session='))?.slice(15) || '';
}
export async function currentUser(request: Request) {
  const token = tokenFrom(request);
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new AccessError('Sign in to continue.', 401);
  const found = await getDb().select({ id: users.id, email: users.email, providerUid: users.providerUid, authTime: sessions.authTime }).from(sessions).innerJoin(users, eq(sessions.userId, users.id)).where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, new Date()))).limit(1);
  if (!found.length) throw new AccessError('Sign in to continue.', 401);
  const row=found[0];
  if(!row.providerUid||!row.authTime)throw new AccessError('Sign in again.',401);
  await checkIdentity(row.providerUid,row.authTime,row.email);
  return {id:row.id,email:row.email};
}
export async function workspaceAccess(request: Request, write = false) {
  const user = await currentUser(request);
  const workspaceId = request.headers.get('x-workspace-id')?.toLowerCase();
  if (!workspaceId || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(workspaceId)) throw new AccessError('Choose a workspace.', 400);
  const found = await getDb().select({ role: memberships.role, name: workspaces.name }).from(memberships).innerJoin(workspaces, eq(memberships.workspaceId, workspaces.id)).where(and(eq(memberships.userId, user.id), eq(memberships.workspaceId, workspaceId))).limit(1);
  if (!found.length) throw new AccessError('Workspace not found.', 404);
  if (write && found[0].role === 'Viewer') throw new AccessError('Viewers cannot change records.', 403);
  return { user, workspaceId, role: found[0].role as Role, workspaceName: found[0].name };
}
export async function requireCurrentAdmin(tx: Tx, { workspaceId, user }: Awaited<ReturnType<typeof workspaceAccess>>, message: string) {
  const [acting] = await tx.select({ role: memberships.role }).from(memberships)
    .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, user.id))).for('share');
  if (acting?.role !== 'Admin') throw new AccessError(message, 403);
}
export async function signOut(request: Request) {
  const token = tokenFrom(request);
  if (token) await getDb().delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
}
