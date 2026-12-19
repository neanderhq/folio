import { and, eq, isNull, ne, or, sql } from 'drizzle-orm';
import type { Role } from './auth';
import { deals, memberships, salesTeams, tasks, type notes, type companies, type people } from './schema';

export function visibleToRole(table: typeof companies | typeof people | typeof deals, role: Role) {
  return role === 'Viewer' ? eq(table.intakeRestricted, false) : undefined;
}

// A workspace Admin can read across teams. Ordinary record edits still require
// team membership for scoped deals and the caller's existing write checks.
export function dealTeamScope(userId: string, mode: 'read' | 'write' = 'read') {
  const adminRead = mode === 'read' ? sql`or ${memberships.role} = 'Admin'` : undefined;
  return or(isNull(deals.teamId), sql`exists (
    select 1 from ${salesTeams} join ${memberships}
      on ${memberships.workspaceId} = ${salesTeams.workspaceId}
    where ${salesTeams.workspaceId} = ${deals.workspaceId}
      and ${salesTeams.id} = ${deals.teamId}
      and ${memberships.userId} = ${userId}
      and ${memberships.role} in ('Admin', 'Member')
      and (${memberships.userId} = any(${salesTeams.memberIds}) ${adminRead})
  )`)!;
}

export function linkedDealScope(
  targetType: typeof tasks.targetType | typeof notes.targetType,
  targetId: typeof tasks.targetId | typeof notes.targetId,
  workspaceId: string,
  userId: string,
  mode: 'read' | 'write' = 'read',
) {
  return or(ne(targetType, 'deal'), sql`exists (
    select 1 from ${deals} where ${deals.id} = ${targetId}
      and ${deals.workspaceId} = ${workspaceId} and ${dealTeamScope(userId, mode)}
  )`)!;
}

export const activeTask = () => and(isNull(tasks.cancelledAt), isNull(tasks.archivedAt));
