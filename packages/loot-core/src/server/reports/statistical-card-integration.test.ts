import { beforeEach, describe, expect, it } from 'vitest';

import { aqlQuery } from '#server/aql';
import * as db from '#server/db';
import { loadMappings } from '#server/db/mappings';
import { conditionsToAQL } from '#server/transactions/transaction-rules';
import { q } from '#shared/query';
import type { RuleConditionEntity } from '#types/models';

beforeEach(async () => {
  await global.emptyDatabase()();
  await loadMappings();
  await db.insertAccount({ id: 'checking', name: 'Checking', offbudget: 0 });
  await db.insertAccount({ id: 'savings', name: 'Savings', offbudget: 1 });
  await db.insertCategoryGroup({ id: 'living', name: 'Living' });
  await db.insertCategoryGroup({ id: 'work', name: 'Work' });
  await db.insertCategory({ id: 'food', name: 'Food', cat_group: 'living' });
  await db.insertCategory({ id: 'salary', name: 'Salary', cat_group: 'work' });
  await db.insertPayee({ id: 'store', name: 'Store' });
  await db.insertPayee({ id: 'employer', name: 'Employer' });
  for (const transaction of [
    {
      id: 'expense',
      account: 'checking',
      category: 'food',
      payee: 'store',
      amount: -1200,
    },
    {
      id: 'refund',
      account: 'checking',
      category: 'food',
      payee: 'store',
      amount: 200,
    },
    {
      id: 'income',
      account: 'checking',
      category: 'salary',
      payee: 'employer',
      amount: 3000,
    },
    {
      id: 'off-budget',
      account: 'savings',
      category: 'food',
      payee: 'store',
      amount: -500,
    },
    {
      id: 'outside',
      account: 'checking',
      category: 'food',
      payee: 'store',
      amount: -900,
    },
  ]) {
    await db.insertTransaction({
      ...transaction,
      date: transaction.id === 'outside' ? '2024-02-01' : '2024-01-15',
    });
  }
});

describe('Statistical Card and native report query semantics', () => {
  it.each<{
    name: string;
    conditions: RuleConditionEntity[];
    op?: 'and' | 'or';
    expected: string[];
  }>([
    {
      name: 'no filters',
      conditions: [],
      expected: ['expense', 'refund', 'income', 'off-budget'],
    },
    {
      name: 'category id',
      conditions: [{ field: 'category', op: 'is', value: 'food' }],
      expected: ['expense', 'refund', 'off-budget'],
    },
    {
      name: 'category name',
      conditions: [{ field: 'category', op: 'contains', value: 'Foo' }],
      expected: ['expense', 'refund', 'off-budget'],
    },
    {
      name: 'group id',
      conditions: [{ field: 'category_group', op: 'is', value: 'living' }],
      expected: ['expense', 'refund', 'off-budget'],
    },
    {
      name: 'group name',
      conditions: [{ field: 'category_group', op: 'contains', value: 'Liv' }],
      expected: ['expense', 'refund', 'off-budget'],
    },
    {
      name: 'payee',
      conditions: [{ field: 'payee', op: 'is', value: 'store' }],
      expected: ['expense', 'refund', 'off-budget'],
    },
    {
      name: 'account',
      conditions: [{ field: 'account', op: 'is', value: 'savings' }],
      expected: ['off-budget'],
    },
    {
      name: 'on-budget accounts',
      conditions: [{ field: 'account', op: 'onBudget', value: '' }],
      expected: ['expense', 'refund', 'income'],
    },
    {
      name: 'off-budget accounts',
      conditions: [{ field: 'account', op: 'offBudget', value: '' }],
      expected: ['off-budget'],
    },
    {
      name: 'expenses',
      conditions: [{ field: 'amount', op: 'lt', value: 0 }],
      expected: ['expense', 'off-budget'],
    },
    {
      name: 'income and refunds',
      conditions: [{ field: 'amount', op: 'gt', value: 0 }],
      expected: ['refund', 'income'],
    },
    {
      name: 'AND',
      conditions: [
        { field: 'category', op: 'is', value: 'food' },
        { field: 'account', op: 'is', value: 'checking' },
      ],
      expected: ['expense', 'refund'],
    },
    {
      name: 'OR',
      op: 'or',
      conditions: [
        { field: 'category', op: 'is', value: 'salary' },
        { field: 'account', op: 'is', value: 'savings' },
      ],
      expected: ['income', 'off-budget'],
    },
    {
      name: 'unknown id',
      conditions: [{ field: 'category', op: 'is', value: 'missing' }],
      expected: [],
    },
  ])(
    'matches $name with the native Summary query',
    async ({ conditions, op = 'and', expected }) => {
      const { filters, errors } = conditionsToAQL(conditions);
      expect(errors).toEqual([]);
      const dateFilter = {
        $and: [
          { date: { $gte: '2024-01-01' } },
          { date: { $lte: '2024-01-31' } },
        ],
      };
      const filter = { [op === 'or' ? '$or' : '$and']: filters };
      // Same transaction query shapes as Statistical Card and Summary Card.
      const statistical = await aqlQuery(
        q('transactions')
          .options({ splits: 'inline' })
          .filter(dateFilter)
          .filter(filter)
          .select(['id', 'amount', 'date']),
      );
      const native = await aqlQuery(
        q('transactions')
          .filter(dateFilter)
          .filter(filter)
          .select(['id', 'amount', 'date']),
      );
      expect(statistical.data).toEqual(native.data);
      expect(
        statistical.data.map((row: { id: string }) => row.id).sort(),
      ).toEqual(expected.sort());
      const summary = await aqlQuery(
        q('transactions')
          .filter(dateFilter)
          .filter(filter)
          .select([
            { amount: { $sum: '$amount' } },
            { count: { $count: '*' } },
          ]),
      );
      const sum = statistical.data.reduce(
        (total: number, row: { amount: number }) => total + row.amount,
        0,
      );
      expect(summary.data[0]?.amount ?? 0).toBe(sum);
      expect(summary.data[0]?.count ?? 0).toBe(statistical.data.length);
    },
  );

  it.each([
    { op: 'and', expected: ['expense'] },
    { op: 'or', expected: ['expense', 'income', 'off-budget', 'refund'] },
  ] as const)(
    'combines a custom query filter with native conditions using $op',
    async ({ op, expected }) => {
      const { filters, errors } = conditionsToAQL([
        { field: 'category', op: 'is', value: 'food' },
      ]);
      expect(errors).toEqual([]);
      const queryFilter = { id: { $oneof: ['expense', 'income'] } };
      const filter = {
        [op === 'or' ? '$or' : '$and']: [...filters, queryFilter],
      };
      const result = await aqlQuery(
        q('transactions')
          .options({ splits: 'inline' })
          .filter({
            $and: [
              { date: { $gte: '2024-01-01' } },
              { date: { $lte: '2024-01-31' } },
            ],
          })
          .filter(filter)
          .select(['id']),
      );
      expect(result.data.map((row: { id: string }) => row.id).sort()).toEqual(
        [...expected].sort(),
      );
    },
  );

  it('compares inline splits with native report defaults without counting the parent', async () => {
    await db.insertTransaction({
      id: 'parent',
      date: '2024-01-15',
      account: 'checking',
      amount: -300,
      is_parent: 1,
    });
    await db.insertTransaction({
      id: 'child-a',
      date: '2024-01-15',
      account: 'checking',
      category: 'food',
      amount: -100,
      is_child: 1,
      parent_id: 'parent',
    });
    await db.insertTransaction({
      id: 'child-b',
      date: '2024-01-15',
      account: 'checking',
      category: 'salary',
      amount: -200,
      is_child: 1,
      parent_id: 'parent',
    });
    const filter = { id: { $oneof: ['parent', 'child-a', 'child-b'] } };
    const statistical = await aqlQuery(
      q('transactions')
        .options({ splits: 'inline' })
        .filter(filter)
        .select(['id', 'amount']),
    );
    const native = await aqlQuery(
      q('transactions').filter(filter).select(['id', 'amount']),
    );
    expect(statistical.data).toEqual(native.data);
    expect(
      statistical.data.map((row: { id: string }) => row.id).sort(),
    ).toEqual(['child-a', 'child-b']);
  });

  it.each([true, false])(
    'matches native transfer filtering for transfer=%s',
    async isTransfer => {
      await db.insertTransaction({
        id: 'transfer-out',
        date: '2024-01-15',
        account: 'checking',
        amount: -400,
        transfer_id: 'transfer-in',
      });
      await db.insertTransaction({
        id: 'transfer-in',
        date: '2024-01-15',
        account: 'savings',
        amount: 400,
        transfer_id: 'transfer-out',
      });
      const { filters, errors } = conditionsToAQL([
        { field: 'transfer', op: 'is', value: isTransfer },
      ]);
      expect(errors).toEqual([]);
      const filter = { $and: filters };
      const statistical = await aqlQuery(
        q('transactions')
          .options({ splits: 'inline' })
          .filter(filter)
          .select(['id', 'amount']),
      );
      const native = await aqlQuery(
        q('transactions').filter(filter).select(['id', 'amount']),
      );
      expect(statistical.data).toEqual(native.data);
      const ids = statistical.data.map((row: { id: string }) => row.id);
      expect(ids.includes('transfer-out')).toBe(isTransfer);
      expect(ids.includes('transfer-in')).toBe(isTransfer);
    },
  );
});
