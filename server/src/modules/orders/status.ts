/**
 * The order lifecycle (docs/DATA_MODEL.md, "Statuses") and the only way the code changes it.
 *
 * Every change is one conditional UPDATE: `SET status = $to WHERE id = $id AND status IN (<allowed
 * from>)`. Whoever gets there second (a late webhook, the expiry job, a double-clicked admin button)
 * finds the status already moved and changes nothing, instead of overwriting it. A paid order can
 * never be turned back into payment_failed by an event that arrives late.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import { orders, ORDER_STATUSES } from '../../db/schema.ts';

export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** Where each status may go next. Anything not listed is refused. */
export const NEXT: Record<OrderStatus, readonly OrderStatus[]> = {
  pending_payment: ['paid', 'payment_failed', 'cancelled'],
  // The shopper can try again with another card on the same order.
  payment_failed: ['paid', 'cancelled'],
  paid: ['shipped', 'cancelled'],
  shipped: ['delivered'],
  delivered: ['refunded'], // a return
  cancelled: [], // refunded as part of cancelling, if it was paid
  refunded: [],
};

/** The statuses an order may be in to move to `to`. */
export const allowedFrom = (to: OrderStatus) => ORDER_STATUSES.filter((from) => NEXT[from].includes(to));

/**
 * Moves an order to `to` if its current status allows it, also setting `set` (timestamps and so on).
 * Returns the updated order, or null when it isn't allowed (or the order isn't visible to this
 * transaction's access). Pass `from` to narrow the allowed starting statuses further.
 */
export async function moveOrder(
  tx: Db,
  id: string,
  to: OrderStatus,
  { from = allowedFrom(to), set = {} }: { from?: readonly OrderStatus[]; set?: Partial<typeof orders.$inferInsert> } = {},
) {
  const starts = from.filter((status) => NEXT[status].includes(to));
  if (!starts.length) return null;
  const [order] = await tx
    .update(orders)
    .set({ ...set, status: to, updatedAt: sql`now()` })
    .where(and(eq(orders.id, id), inArray(orders.status, starts)))
    .returning();
  return order ?? null;
}
