/**
 * Taking items out of stock when an order is paid (docs/API.md, "POST /payments/webhook/:provider").
 *
 * Each product is reduced by one conditional UPDATE: `stock_count = stock_count - qty WHERE
 * stock_count >= qty`. The check and the write are a single statement, so there is no gap between
 * reading the stock and changing it for another order to slip into. When two orders race for the
 * last item, PostgreSQL makes the second UPDATE wait for the first to commit, re-checks the condition
 * against the new value, and updates nothing. The products_stock_check constraint (stock >= 0) is
 * the backstop if any other code path ever gets this wrong.
 */
import { and, eq, gte, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import { products } from '../../db/schema.ts';
import { ApiError } from '../../lib/errors.ts';

export type StockLine = { productId: string; quantity: number };

/**
 * Takes every line out of stock, or none of them. Call it inside a transaction: when anything is
 * short it throws out_of_stock (409) with `items` listing the short product ids, and the throw
 * rolls the transaction back, returning anything already taken.
 */
export async function takeStock(tx: Db, lines: StockLine[]) {
  // The same product can appear on several lines (two sizes of one shirt): take the total once.
  const totals = new Map<string, number>();
  for (const { productId, quantity } of lines) totals.set(productId, (totals.get(productId) ?? 0) + quantity);

  const short: string[] = [];
  // Always lock products in the same order (by id), so two orders that share products can't each
  // hold one row and wait forever for the other's: no deadlocks.
  for (const [productId, quantity] of [...totals].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const taken = await tx
      .update(products)
      .set({ stockCount: sql`${products.stockCount} - ${quantity}`, updatedAt: sql`now()` })
      .where(and(eq(products.id, productId), gte(products.stockCount, quantity)))
      .returning({ id: products.id });
    if (!taken.length) short.push(productId);
  }
  if (short.length) {
    throw new ApiError(409, 'out_of_stock', 'Some items in your order are no longer available.', { items: short });
  }
}
