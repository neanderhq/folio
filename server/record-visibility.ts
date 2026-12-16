import { and, eq, isNull } from 'drizzle-orm';
import type { Role } from './auth';
import { tasks, type companies, type deals, type people } from './schema';

export function visibleToRole(table: typeof companies | typeof people | typeof deals, role: Role) {
  return role === 'Viewer' ? eq(table.intakeRestricted, false) : undefined;
}

export const activeTask = () => and(isNull(tasks.cancelledAt), isNull(tasks.archivedAt));
