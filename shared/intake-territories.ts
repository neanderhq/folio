export const MAX_TERRITORIES = 20;
export const MAX_TERRITORY_MEMBERS = 20;
export const MAX_TERRITORY_NAME = 80;

export type IntakeTerritory = { name: string };
export type IntakeRoster = IntakeTerritory & { memberIds: string[]; version: string };

export function nextRosterMember(memberIds: string[], nextIndex: number, eligible: ReadonlySet<string>) {
  for (let offset = 0; offset < memberIds.length; offset++) {
    const index = (nextIndex + offset) % memberIds.length;
    const memberId = memberIds[index];
    if (eligible.has(memberId)) return { memberId, nextIndex: (index + 1) % memberIds.length };
  }
  return null;
}
