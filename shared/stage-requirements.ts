import type { STAGES } from './crm';

export type Stage = typeof STAGES[number];
export type StageRequirements = Partial<Record<Stage, string[]>>;
export const dealFields = {
  name: 'Deal name',
  companyId: 'Company',
  personId: 'Person',
  owner: 'Owner',
  valueCents: 'Expected value',
  currency: 'Currency',
} as const;

export function hasDealValue(value: unknown) {
  return value != null && (typeof value !== 'string' || value.trim() !== '');
}
