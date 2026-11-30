/**
 * Taking stock when orders are paid, including many orders racing for the last few items.
 *
 * PGlite (the default) runs one transaction at a time, so it checks the logic but can't produce a
 * real race. Set TEST_DATABASE_URL to a throwaway PostgreSQL to also run every test against real
 * concurrent connections, where the second UPDATE genuinely waits on the first one's row lock:
 *
 *   docker run --rm -d -p 55432:5432 -e POSTGRES_PASSWORD=test --name nova-stock-test postgres:17-alpine
 *   TEST_DATABASE_URL=postgres://postgres:test@localhost:55432/postgres npm test -- test/stock.test.ts
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { createDb, type Database } from '../src/db/client.ts';
import { categories, products } from '../src/db/schema.ts';
import { ApiError } from '../src/lib/errors.ts';
import { takeStock, type StockLine } from '../src/modules/orders/stock.ts';

const backends = [
  { name: 'PGlite', url: undefined },
  { name: 'PostgreSQL (real concurrent connections)', url: process.env.TEST_DATABASE_URL },
];

for (const backend of backends) {
  describe(`taking stock: ${backend.name}`, { skip: backend.name !== 'PGlite' && !backend.url && 'set TEST_DATABASE_URL' }, () => {
    let database: Database;
    // Fresh ids each run, so the real database can be reused between runs.
    const run = randomUUID().slice(0, 8);
    const categoryId = `test-stock-${run}`;
    const ids = { lamp: `${categoryId}-lamp`, chair: `${categoryId}-chair`, rug: `${categoryId}-rug` };

    before(async () => {
      database = await createDb({ url: backend.url, pool: { max: 10 } });
      await database.migrate();
      await database.asOwner(async (db) => {
        await db.insert(categories).values({ id: categoryId, slug: categoryId, name: 'Test', tagline: 'Test', imageUrl: '/x.jpg', position: 999 });
        await db.insert(products).values(
          Object.values(ids).map((id) => ({ id, slug: id, name: id, description: 'Test', categoryId, priceCents: 1000 })),
        );
      });
    });
    after(async () => {
      await database.asOwner(async (db) => {
        await db.delete(products).where(eq(products.categoryId, categoryId));
        await db.delete(categories).where(eq(categories.id, categoryId));
      });
      await database.close();
    });

    const setStock = (stock: Record<string, number>) =>
      database.asOwner(async (db) => {
        for (const [id, stockCount] of Object.entries(stock)) await db.update(products).set({ stockCount }).where(eq(products.id, id));
      });
    const stockOf = async () => {
      const rows = await database.db.select({ id: products.id, stock: products.stockCount }).from(products).where(inArray(products.id, Object.values(ids)));
      return Object.fromEntries(rows.map((row) => [row.id, row.stock]));
    };
    /** One order being paid: its own transaction, as the payment webhook will run it. */
    const pay = (lines: StockLine[]) => database.db.transaction((tx) => takeStock(tx, lines));
    const isOutOfStock = (error: unknown) => error instanceof ApiError && error.code === 'out_of_stock' && error.status === 409;

    it('takes the quantity when there is enough', async () => {
      await setStock({ [ids.lamp]: 5 });
      await pay([{ productId: ids.lamp, quantity: 2 }]);
      assert.equal((await stockOf())[ids.lamp], 3);
    });

    it('sells the last few items exactly once when many orders race for them', async () => {
      await setStock({ [ids.lamp]: 5 });
      // 30 shoppers pay at the same moment, for 5 lamps.
      const results = await Promise.allSettled(Array.from({ length: 30 }, () => pay([{ productId: ids.lamp, quantity: 1 }])));
      const sold = results.filter((r) => r.status === 'fulfilled').length;
      const refused = results.filter((r) => r.status === 'rejected');
      assert.equal(sold, 5, 'exactly as many orders succeed as there were lamps');
      assert.equal(refused.length, 25);
      for (const r of refused) assert.ok(isOutOfStock(r.reason), `refused with out_of_stock, not ${(r as PromiseRejectedResult).reason}`);
      assert.equal((await stockOf())[ids.lamp], 0, 'never negative, never left over');
    });

    it('is all or nothing: one short item leaves every other item untouched', async () => {
      await setStock({ [ids.lamp]: 3, [ids.chair]: 1, [ids.rug]: 3 });
      await assert.rejects(
        pay([
          { productId: ids.lamp, quantity: 1 },
          { productId: ids.chair, quantity: 2 },
          { productId: ids.rug, quantity: 1 },
        ]),
        (error) => isOutOfStock(error) && String((error as ApiError).extra?.items) === ids.chair,
      );
      assert.deepEqual(await stockOf(), { [ids.lamp]: 3, [ids.chair]: 1, [ids.rug]: 3 }, 'the lamp and rug taken before the chair failed are put back');
    });

    it('adds up the same product across lines (two sizes of one item)', async () => {
      await setStock({ [ids.rug]: 3 });
      await assert.rejects(
        pay([
          { productId: ids.rug, quantity: 2 },
          { productId: ids.rug, quantity: 2 },
        ]),
        isOutOfStock,
      );
      assert.equal((await stockOf())[ids.rug], 3);
    });

    it('never deadlocks when orders share products in opposite orders', async () => {
      await setStock({ [ids.lamp]: 20, [ids.chair]: 20 });
      // Half list the lamp first, half the chair first. Without a fixed lock order, two of these could
      // each hold one row and wait on the other's: PostgreSQL would abort one with a deadlock error.
      const orders = Array.from({ length: 20 }, (_, i) =>
        pay(
          i % 2
            ? [{ productId: ids.lamp, quantity: 1 }, { productId: ids.chair, quantity: 1 }]
            : [{ productId: ids.chair, quantity: 1 }, { productId: ids.lamp, quantity: 1 }],
        ),
      );
      await Promise.all(orders);
      const stock = await stockOf();
      assert.deepEqual([stock[ids.lamp], stock[ids.chair]], [0, 0]);
    });
  });
}
