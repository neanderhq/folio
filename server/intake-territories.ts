import { and, eq, inArray } from 'drizzle-orm';
import { MAX_TERRITORY_NAME, nextRosterMember } from '../shared/intake-territories';
import { AccessError } from './access-error';
import type { getDb } from './db';
import { intakeTerritories, memberships } from './schema';

type Tx = Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0];

export function territoryName(value: unknown) {
  if (value == null) return '';
  if (typeof value !== 'string' || value.trim().length > MAX_TERRITORY_NAME || value.includes('\0')) {
    throw new AccessError(`Enter a territory name of at most ${MAX_TERRITORY_NAME} characters.`, 400);
  }
  return value.trim();
}

export const territoryScope = (workspaceId: string, name: string) =>
  and(eq(intakeTerritories.workspaceId, workspaceId), eq(intakeTerritories.key, name.toLowerCase()));

export async function eligibleRosterMembers(tx: Tx, workspaceId: string, memberIds: string[]) {
  const members = await tx.select({ id: memberships.userId, role: memberships.role }).from(memberships)
    .where(and(eq(memberships.workspaceId, workspaceId), inArray(memberships.userId, memberIds)))
    .for('share');
  return new Set(members.filter(member => member.role === 'Admin' || member.role === 'Member').map(member => member.id));
}

// Intake creation and roster edits hold the same workspace advisory lock.
export async function routeIntake(tx: Tx, workspaceId: string, territory: string, manualOwnerId: string | null) {
  if (territory) {
    const scope = territoryScope(workspaceId, territory);
    const [roster] = await tx.select().from(intakeTerritories).where(scope);
    if (roster) {
      const eligible = await eligibleRosterMembers(tx, workspaceId, roster.memberIds);
      const choice = nextRosterMember(roster.memberIds, roster.nextIndex, eligible);
      if (choice) {
        await tx.update(intakeTerritories).set({ nextIndex: choice.nextIndex }).where(scope);
        return { ownerId: choice.memberId, reason: `Territory rotation: ${roster.name}.` };
      }
      return { ownerId: manualOwnerId, reason: `Manual fallback: no eligible members in ${roster.name}.` };
    }
    return { ownerId: manualOwnerId, reason: `Manual fallback: no roster for ${territory}.` };
  }
  return { ownerId: manualOwnerId, reason: 'Manual owner selected.' };
}
