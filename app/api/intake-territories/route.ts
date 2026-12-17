import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { NextResponse } from 'next/server';
import { MAX_TERRITORIES, MAX_TERRITORY_MEMBERS } from '../../../shared/intake-territories';
import { AccessError, requireCurrentAdmin, sameOrigin, workspaceAccess } from '../../../server/auth';
import { getDb } from '../../../server/db';
import { followupLock } from '../../../server/followups';
import { eligibleRosterMembers, territoryName, territoryScope } from '../../../server/intake-territories';
import { readBodyText } from '../../../server/request-body';
import { intakeTerritories } from '../../../server/schema';

export const dynamic = 'force-dynamic';

const adminMessage = 'Only workspace Admins can manage intake territories.';
const fail = (error: unknown) => error instanceof AccessError
  ? NextResponse.json({ error: error.message }, { status: error.status })
  : NextResponse.json({ error: 'Intake territories are temporarily unavailable.' }, { status: 503 });

export async function GET(request: Request) {
  try {
    const { workspaceId, role } = await workspaceAccess(request, true);
    const territories = await getDb().select({
      name: intakeTerritories.name, memberIds: intakeTerritories.memberIds, version: intakeTerritories.version,
    }).from(intakeTerritories).where(eq(intakeTerritories.workspaceId, workspaceId)).orderBy(intakeTerritories.name);
    return NextResponse.json({ territories: role === 'Admin' ? territories : territories.map(({ name }) => ({ name })) });
  } catch (error) { return fail(error); }
}

export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const access = await workspaceAccess(request, true);
    if (access.role !== 'Admin') throw new AccessError(adminMessage, 403);
    const raw = await readBodyText(request, 4096, () => new AccessError('Roster is too large.', 413));
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(raw);
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    } catch { throw new AccessError('Provide a valid roster.', 400); }
    const name = territoryName(body.name), version = body.version;
    if (!name || (version !== null && typeof version !== 'string')) {
      throw new AccessError('Provide a territory name and roster version.', 400);
    }
    if (body.action !== 'save' && body.action !== 'remove') throw new AccessError('Choose a roster action.', 400);
    const { workspaceId } = access;
    await getDb().transaction(async tx => {
      await tx.execute(followupLock(workspaceId));
      await requireCurrentAdmin(tx, access, adminMessage);
      const scope = territoryScope(workspaceId, name);
      const [current] = await tx.select().from(intakeTerritories).where(scope);
      if ((current?.version ?? null) !== version) {
        throw new AccessError('This territory changed. Reopen workspace settings to load the saved roster.', 409);
      }
      if (body.action === 'remove') {
        if (!current) throw new AccessError('Territory roster not found.', 404);
        await tx.delete(intakeTerritories).where(scope);
        return;
      }
      const requested = body.memberIds;
      if (!Array.isArray(requested) || !requested.length || requested.length > MAX_TERRITORY_MEMBERS ||
          !requested.every(id => typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))) {
        throw new AccessError(`Choose between 1 and ${MAX_TERRITORY_MEMBERS} roster members.`, 400);
      }
      const memberIds = [...new Set(requested.map((id: string) => id.toLowerCase()))];
      if (memberIds.length !== requested.length) throw new AccessError('Each roster member must be unique.', 400);
      const eligible = await eligibleRosterMembers(tx, workspaceId, memberIds);
      if (eligible.size !== memberIds.length) throw new AccessError('Choose current Admins or Members in this workspace.', 409);
      if (current) {
        const unchangedOrder = current.memberIds.length === memberIds.length &&
          current.memberIds.every((id, index) => id === memberIds[index]);
        if (!unchangedOrder) {
          await tx.update(intakeTerritories).set({ memberIds, nextIndex: 0, version: randomUUID() }).where(scope);
        }
      } else {
        const rosters = await tx.select({ key: intakeTerritories.key }).from(intakeTerritories)
          .where(eq(intakeTerritories.workspaceId, workspaceId)).limit(MAX_TERRITORIES);
        if (rosters.length >= MAX_TERRITORIES) throw new AccessError(`This workspace is limited to ${MAX_TERRITORIES} territories.`, 409);
        await tx.insert(intakeTerritories).values({ workspaceId, name, key: name.toLowerCase(), memberIds });
      }
    });
    return NextResponse.json({ ok: true });
  } catch (error) { return fail(error); }
}
