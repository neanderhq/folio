import assert from 'node:assert/strict';
import test from 'node:test';
import { checkCrmWriteBudget } from '../server/crm-write-budget';

test('CRM write budgets are isolated by workspace and reset after expiry', () => {
  const first = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const second = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  for (let write = 0; write < 60; write++) checkCrmWriteBudget(first, 0);

  assert.throws(() => checkCrmWriteBudget(first.toUpperCase(), 1_000), { status: 429, retryAfter: 59 });
  assert.doesNotThrow(() => checkCrmWriteBudget(second, 1_000));
  assert.doesNotThrow(() => checkCrmWriteBudget(first, 60_000));
});
