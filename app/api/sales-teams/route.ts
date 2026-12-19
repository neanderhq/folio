import { NextResponse } from 'next/server';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { AccessError, requireCurrentAdmin, sameOrigin, workspaceAccess } from '../../../server/auth';
import { getDb } from '../../../server/db';
import { followupLock } from '../../../server/followups';
import { readBodyText } from '../../../server/request-body';
import { deals, memberships, salesTeams } from '../../../server/schema';

export const dynamic = 'force-dynamic';

const adminOnly = 'Only workspace Admins can manage sales teams and deal scope.';
const uuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);

function fail(error: unknown) {
  if (error instanceof AccessError) return NextResponse.json({ error: error.message }, { status: error.status });
  console.error('Sales team request failed', error);
  return NextResponse.json({ error: 'Sales teams are temporarily unavailable.' }, { status: 503 });
}

export async function GET(request: Request) {
  try {
    const access = await workspaceAccess(request);
    const teams = await getDb().transaction(async tx => {
      await requireCurrentAdmin(tx, access, adminOnly);
      return tx.select().from(salesTeams).where(eq(salesTeams.workspaceId, access.workspaceId)).orderBy(salesTeams.name);
    });
    return NextResponse.json({ teams });
  } catch (error) { return fail(error); }
}

export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const access = await workspaceAccess(request, true);
    if (access.role !== 'Admin') throw new AccessError(adminOnly, 403);
    const raw = await readBodyText(request, 8192, () => new AccessError('Team request is too large.', 413));
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(raw);
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    } catch { throw new AccessError('Provide a valid team request.', 400); }
    const { workspaceId } = access;
    const result = await getDb().transaction(async tx => {
      await tx.execute(followupLock(workspaceId));
      await requireCurrentAdmin(tx, access, adminOnly);

      if (body.action === 'assign') {
        const { dealId, teamId, version } = body;
        if (typeof dealId !== 'number' || !Number.isInteger(dealId) || dealId < 1 || dealId > 2147483647 ||
            typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1 || (teamId !== null && !uuid(teamId))) {
          throw new AccessError('Choose a deal, version, and team scope.', 400);
        }
        const scope = and(eq(deals.workspaceId, workspaceId), eq(deals.id, dealId), isNull(deals.deletedAt));
        const [deal] = await tx.select().from(deals).where(scope).for('update');
        if (!deal) throw new AccessError('Deal not found.', 404);
        if (deal.version !== version) throw new AccessError('This deal changed. Reload it before changing its scope.', 409);
        const selected = teamId?.toLowerCase() ?? null;
        if (selected) {
          const [team] = await tx.select({ id: salesTeams.id }).from(salesTeams)
            .where(and(eq(salesTeams.workspaceId, workspaceId), eq(salesTeams.id, selected)));
          if (!team) throw new AccessError('Sales team not found.', 404);
        }
        if (deal.teamId === selected) return deal;
        const [updated] = await tx.update(deals).set({ teamId: selected, version: version + 1 }).where(scope).returning();
        // Old links and follow-up history still reference retired deal IDs.
        await tx.execute(sql`
          WITH RECURSIVE aliases(id) AS (
            SELECT id FROM deals WHERE workspace_id = ${workspaceId} AND merged_into_id = ${dealId}
            UNION
            SELECT d.id FROM deals d JOIN aliases a ON d.merged_into_id = a.id
            WHERE d.workspace_id = ${workspaceId}
          )
          UPDATE deals SET team_id = ${selected}, version = version + 1
          WHERE workspace_id = ${workspaceId} AND id IN (SELECT id FROM aliases)
        `);
        return updated;
      }

      if (body.action !== 'save') throw new AccessError('Choose a team action.', 400);
      const { id, version, memberIds } = body;
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name || name.length > 80 || name.includes('\0') ||
          (id !== undefined && (!uuid(id) || !Number.isSafeInteger(version))) ||
          !Array.isArray(memberIds) || memberIds.length > 100 || !memberIds.every(uuid)) {
        throw new AccessError('Enter a team name and choose up to 100 workspace members.', 400);
      }
      const members = [...new Set(memberIds.map(memberId => memberId.toLowerCase()))];
      if (members.length) {
        const roster = await tx.select({ role: memberships.role }).from(memberships)
          .where(and(eq(memberships.workspaceId, workspaceId), inArray(memberships.userId, members))).for('share');
        if (roster.length !== members.length || roster.some(member => member.role !== 'Admin' && member.role !== 'Member')) {
          throw new AccessError('Choose current Admins or Members in this workspace.', 409);
        }
      }
      const [other] = await tx.select({ id: salesTeams.id }).from(salesTeams)
        .where(and(eq(salesTeams.workspaceId, workspaceId), eq(salesTeams.name, name)));
      if (other && other.id !== id) throw new AccessError('A team already uses this name.', 409);
      if (typeof id !== 'string') {
        const [created] = await tx.insert(salesTeams).values({ workspaceId, name, memberIds: members }).returning();
        return created;
      }
      const scope = and(eq(salesTeams.workspaceId, workspaceId), eq(salesTeams.id, id));
      const [current] = await tx.select().from(salesTeams).where(scope);
      if (!current) throw new AccessError('Sales team not found.', 404);
      if (current.version !== version) throw new AccessError('This team changed. Reload it before saving.', 409);
      const [updated] = await tx.update(salesTeams).set({ name, memberIds: members, version: current.version + 1 })
        .where(scope).returning();
      return updated;
    });
    return NextResponse.json(result, { status: body.action === 'save' && body.id === undefined ? 201 : 200 });
  } catch (error) { return fail(error); }
}
