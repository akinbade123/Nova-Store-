/**
 * What happens to an order when the payment provider reports back, and to orders never paid
 * (docs/API.md, "POST /payments/webhook/:provider" and "Orders that are never paid").
 *
 * Provider-neutral: the webhook route (once a provider is chosen) verifies the signature, turns the
 * provider's event into a PaymentEvent, calls handlePaymentEvent, and carries out any refund the
 * outcome asks for. The races this file closes:
 *
 * - The same event delivered twice at once. Recording it and acting on it happen in one transaction,
 *   and the unique (provider, event_id) index lets only one delivery record it; the other changes nothing.
 * - Events arriving out of order. Status changes go through moveOrder, which never takes a paid order
 *   back to payment_failed.
 * - A payment landing just as the 30-minute expiry cancels the order. Both lock the order row, so one
 *   goes first. If expiry won, the payment is kept on record (paid_at) and the outcome is a refund:
 *   a shopper is never charged for an order that silently stays cancelled.
 * - Two paid orders racing for the last item: takeStock lets one have it; the other is cancelled and refunded.
 */
import { and, eq, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import { withAccess } from '../../db/access.ts';
import type { Db } from '../../db/client.ts';
import { orderItems, orders, paymentEvents } from '../../db/schema.ts';
import { newId } from '../../lib/crypto.ts';
import { ApiError } from '../../lib/errors.ts';
import { moveOrder } from '../orders/status.ts';
import { takeStock } from '../orders/stock.ts';

/** A provider's webhook event, after its signature has been verified. */
export type PaymentEvent = {
  provider: string;
  /** The provider's own id for this event: deliveries with the same id are the same event. */
  eventId: string;
  type: 'charge.succeeded' | 'charge.failed';
  /** Our payment reference (orders.payment_reference), which the provider echoes back. */
  reference: string;
  /** What the provider actually charged, in the smallest unit (cents, kobo). */
  amountCents: number;
  currency: string;
  /** The raw event, kept for the record. */
  payload: unknown;
};

export type PaymentOutcome =
  /** Already handled: a repeated delivery. Answer the provider 200 and do nothing. */
  | { result: 'duplicate' }
  /** No order has this reference. Recorded for investigation. */
  | { result: 'unknown_order' }
  | { result: 'paid'; orderId: string }
  | { result: 'failed'; orderId: string }
  /** Nothing to change, e.g. a late "failed" for an order that's already paid. */
  | { result: 'ignored'; orderId: string; reason: 'already_paid' | 'already_settled' }
  /** Money was taken but the order can't go ahead: the caller must refund it through the provider. */
  | { result: 'refund'; orderId: string; reason: 'cancelled' | 'out_of_stock' | 'amount_mismatch' };

const AWAITING_PAYMENT = ['pending_payment', 'payment_failed'] as const;

export function handlePaymentEvent(db: Db, event: PaymentEvent): Promise<PaymentOutcome> {
  // Acting for this payment only: the row-level policies (drizzle/0006) show no other order.
  return withAccess(db, { paymentReference: event.reference }, async (tx) => {
    // Lock the order first, so events for one order, and the expiry job, take turns.
    const [order] = await tx.select().from(orders).where(eq(orders.paymentReference, event.reference)).for('update');

    const [recorded] = await tx
      .insert(paymentEvents)
      .values({ id: newId('PE-'), provider: event.provider, eventId: event.eventId, orderId: order?.id ?? null, type: event.type, payload: event.payload })
      .onConflictDoNothing()
      .returning({ id: paymentEvents.id });
    if (!recorded) return { result: 'duplicate' };
    if (!order) return { result: 'unknown_order' };

    if (event.type === 'charge.failed') {
      const failed = await moveOrder(tx, order.id, 'payment_failed', { from: ['pending_payment'] });
      return failed ? { result: 'failed', orderId: order.id } : { result: 'ignored', orderId: order.id, reason: 'already_settled' };
    }

    // A successful charge.
    const now = new Date();
    if (order.status === 'cancelled') {
      // The expiry job (or the shopper) cancelled first. Keep a record that money arrived, and refund it.
      await tx.update(orders).set({ paidAt: order.paidAt ?? now, updatedAt: now }).where(eq(orders.id, order.id));
      return { result: 'refund', orderId: order.id, reason: 'cancelled' };
    }
    if (!(AWAITING_PAYMENT as readonly string[]).includes(order.status)) {
      return { result: 'ignored', orderId: order.id, reason: 'already_paid' };
    }
    if (event.amountCents !== order.totalCents || event.currency.toUpperCase() !== order.currency) {
      // Never accept a different amount as payment for this order (a tampered or misrouted payment).
      await moveOrder(tx, order.id, 'payment_failed', { from: ['pending_payment'] });
      return { result: 'refund', orderId: order.id, reason: 'amount_mismatch' };
    }

    const items = await tx.select({ productId: orderItems.productId, quantity: orderItems.quantity })
      .from(orderItems)
      .where(and(eq(orderItems.orderId, order.id), isNotNull(orderItems.productId)));
    try {
      // A savepoint: if anything is short, only the stock taken so far is undone, not the event record.
      await tx.transaction((inner) => takeStock(inner as unknown as Db, items as { productId: string; quantity: number }[]));
    } catch (error) {
      if (!(error instanceof ApiError && error.code === 'out_of_stock')) throw error;
      await moveOrder(tx, order.id, 'cancelled', { from: AWAITING_PAYMENT, set: { paidAt: now, cancelledAt: now } });
      return { result: 'refund', orderId: order.id, reason: 'out_of_stock' };
    }
    await moveOrder(tx, order.id, 'paid', { from: AWAITING_PAYMENT, set: { paidAt: now } });
    return { result: 'paid', orderId: order.id };
  });
}

/**
 * Cancels orders still waiting for payment after `olderThanMinutes`. Run on a schedule. Nothing was
 * taken from stock for them (stock is taken only when payment succeeds), so there's nothing to return.
 * Returns how many were cancelled.
 */
export function expireUnpaid(db: Db, { olderThanMinutes = 30 } = {}) {
  return withAccess(db, { job: 'expire_unpaid' }, async (tx) => {
    const now = new Date();
    // Lock the expired orders first. SKIP LOCKED passes over any order a webhook is paying at this
    // moment (it's locked): that order is settled by the webhook, or picked up on the next run.
    const expired = await tx
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.status, 'pending_payment'), lt(orders.createdAt, sql`now() - make_interval(mins => ${olderThanMinutes})`)))
      .for('update', { skipLocked: true });
    if (!expired.length) return 0;
    await tx
      .update(orders)
      .set({ status: 'cancelled', cancelledAt: now, updatedAt: now })
      .where(and(inArray(orders.id, expired.map((order) => order.id)), eq(orders.status, 'pending_payment')));
    return expired.length;
  });
}
