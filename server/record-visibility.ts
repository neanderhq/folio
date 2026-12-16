import { eq } from 'drizzle-orm';
import type { Role } from './auth';
import type { companies, deals, people } from './schema';

export function visibleToRole(table: typeof companies | typeof people | typeof deals, role: Role) {
  return role === 'Viewer' ? eq(table.intakeRestricted, false) : undefined;
}
