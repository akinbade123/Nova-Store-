/**
 * Payment webhooks and unpaid-order expiry, including the races between them.
 *
 * Like test/stock.test.ts: PGlite checks the logic; set TEST_DATABASE_URL to a throwaway PostgreSQL
 * to run every test again on real concurrent connections (CI does).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import { withAccess } from '../src/db/access.ts';
import { createDb, type Database } from '../src/db/client.ts';
import { categories, orderItems, orders, paymentEvents, products } from '../src/db/schema.ts';
import { moveOrder } from '../src/modules/orders/status.ts';
import { expireUnpaid, handlePaymentEvent, type PaymentEvent, type PaymentOutcome } from '../src/modules/payments/process.ts';

const backends = [
  { name: 'PGlite', url: undefined },
  { name: 'PostgreSQL (real concurrent connections)', url: process.env.TEST_DATABASE_URL },
];

for (const backend of backends) {
  describe(`payments: ${backend.name}`, { skip: backend.name !== 'PGlite' && !backend.url && 'set TEST_DATABASE_URL' }, () => {
    let database: Database;
    const run = randomUUID().slice(0, 8);
    const categoryId = `test-pay-${run}`;
    const lamp = `${categoryId}-lamp`;
    let count = 0;

    before(async () => {
      database = await createDb({ url: backend.url, pool: { max: 10 } });
      await database.migrate();
      await database.asOwner(async (db) => {
        await db.insert(categories).values({ id: categoryId, slug: categoryId, name: 'Test', tagline: 'Test', imageUrl: '/x.jpg', position: 999 });
        await db.insert(products).values({ id: lamp, slug: lamp, name: lamp, description: 'Test', categoryId, priceCents: 1000 });
      });
    });
    after(async () => {
      await database.asOwner(async (db) => {
        const ids = (await db.select({ id: orders.id }).from(orders).where(sql`${orders.id} LIKE ${`T${run}-%`}`)).map((o) => o.id);
        if (ids.length) {
          await db.delete(paymentEvents).where(inArray(paymentEvents.orderId, ids));
          await db.delete(orderItems).where(inArray(orderItems.orderId, ids));
          await db.delete(orders).where(inArray(orders.id, ids));
        }
        await db.delete(paymentEvents).where(sql`${paymentEvents.eventId} LIKE ${`${run}-%`}`);
        await db.delete(products).where(eq(products.categoryId, categoryId));
        await db.delete(categories).where(eq(categories.id, categoryId));
      });
      await database.close();
    });

    const setStock = (stockCount: number) => database.asOwner((db) => db.update(products).set({ stockCount }).where(eq(products.id, lamp)));
    const stock = async () => (await database.asOwner((db) => db.select({ n: products.stockCount }).from(products).where(eq(products.id, lamp))))[0]!.n;

    /** An order for `quantity` lamps at $10 each, awaiting payment, as POST /orders will create it. */
    async function newOrder({ quantity = 1, minutesAgo = 0 } = {}) {
      count += 1;
      const id = `T${run}-${count}`;
      const address = { firstName: 'Ada', lastName: 'Okafor', address1: '1 Way', city: 'Lagos', postalCode: '100001', country: 'NG' };
      await database.asOwner(async (db) => {
        await db.insert(orders).values({
          id, checkoutId: randomUUID(), status: 'pending_payment', currency: 'USD', email: 'buyer@example.com', phone: '+2348035550142', marketing: false,
          shippingAddress: address, billingAddress: address, shippingLabel: 'Standard', shippingEta: '3–5 days',
          deliveryMinDate: '2026-12-01', deliveryMaxDate: '2026-12-03', subtotalCents: 1000 * quantity, discountCents: 0, shippingCents: 0,
          totalCents: 1000 * quantity, paymentMethod: 'card', paymentProvider: 'testpay', paymentReference: `${id}-ref`,
          createdAt: new Date(Date.now() - minutesAgo * 60_000),
        });
        await db.insert(orderItems).values({ id: `${id}-1`, orderId: id, productId: lamp, slug: lamp, name: 'Lamp', imageUrl: 'x', unitPriceCents: 1000, quantity });
      });
      return { id, reference: `${id}-ref`, totalCents: 1000 * quantity };
    }
    const event = (order: { reference: string; totalCents: number }, overrides: Partial<PaymentEvent> = {}): PaymentEvent => ({
      provider: 'testpay', eventId: `${run}-${randomUUID()}`, type: 'charge.succeeded', reference: order.reference,
      amountCents: order.totalCents, currency: 'USD', payload: { test: true }, ...overrides,
    });
    const orderRow = async (id: string) => (await database.asOwner((db) => db.select().from(orders).where(eq(orders.id, id))))[0]!;
    const eventsFor = async (id: string) => (await database.asOwner((db) => db.select().from(paymentEvents).where(eq(paymentEvents.orderId, id)))).length;

    it('a successful payment marks the order paid and takes its stock', async () => {
      await setStock(5);
      const order = await newOrder({ quantity: 2 });
      assert.deepEqual(await handlePaymentEvent(database.db, event(order)), { result: 'paid', orderId: order.id });
      const row = await orderRow(order.id);
      assert.equal(row.status, 'paid');
      assert.ok(row.paidAt);
      assert.equal(await stock(), 3);
    });

    it('the same event delivered 10 times at once is applied exactly once', async () => {
      await setStock(5);
      const order = await newOrder();
      const once = event(order);
      const outcomes = await Promise.all(Array.from({ length: 10 }, () => handlePaymentEvent(database.db, { ...once })));
      assert.equal(outcomes.filter((o) => o.result === 'paid').length, 1);
      assert.equal(outcomes.filter((o) => o.result === 'duplicate').length, 9);
      assert.equal(await stock(), 4, 'stock taken once');
      assert.equal(await eventsFor(order.id), 1, 'event recorded once');
    });

    it('a late "failed" never undoes a payment', async () => {
      await setStock(5);
      const order = await newOrder();
      await handlePaymentEvent(database.db, event(order));
      const late = await handlePaymentEvent(database.db, event(order, { type: 'charge.failed' }));
      assert.deepEqual(late, { result: 'ignored', orderId: order.id, reason: 'already_settled' });
      assert.equal((await orderRow(order.id)).status, 'paid');
    });

    it('a failed attempt, then a successful retry, ends paid', async () => {
      await setStock(5);
      const order = await newOrder();
      assert.equal((await handlePaymentEvent(database.db, event(order, { type: 'charge.failed' }))).result, 'failed');
      assert.equal((await orderRow(order.id)).status, 'payment_failed');
      assert.equal((await handlePaymentEvent(database.db, event(order))).result, 'paid');
      assert.equal((await orderRow(order.id)).status, 'paid');
    });

    it('a second successful charge for a paid order is ignored, not applied twice', async () => {
      await setStock(5);
      const order = await newOrder();
      await handlePaymentEvent(database.db, event(order));
      assert.deepEqual(await handlePaymentEvent(database.db, event(order)), { result: 'ignored', orderId: order.id, reason: 'already_paid' });
      assert.equal(await stock(), 4);
    });

    it('refuses a payment for the wrong amount or currency, and asks for a refund', async () => {
      await setStock(5);
      for (const wrong of [{ amountCents: 1 }, { currency: 'NGN' }]) {
        const order = await newOrder();
        assert.deepEqual(await handlePaymentEvent(database.db, event(order, wrong)), { result: 'refund', orderId: order.id, reason: 'amount_mismatch' });
        assert.equal((await orderRow(order.id)).status, 'payment_failed');
      }
      assert.equal(await stock(), 5, 'nothing taken');
    });

    it('records an event for an unknown payment reference, and changes nothing', async () => {
      const outcome = await handlePaymentEvent(database.db, event({ reference: `${run}-nobody`, totalCents: 1000 }));
      assert.deepEqual(outcome, { result: 'unknown_order' });
    });

    it('two paid orders racing for the last lamp: one is paid, the other cancelled and refunded', async () => {
      await setStock(1);
      const [a, b] = [await newOrder(), await newOrder()];
      const outcomes = await Promise.all([handlePaymentEvent(database.db, event(a)), handlePaymentEvent(database.db, event(b))]);
      assert.deepEqual(outcomes.map((o) => o.result).sort(), ['paid', 'refund']);
      const refunded = outcomes.find((o) => o.result === 'refund') as Extract<PaymentOutcome, { result: 'refund' }>;
      assert.equal(refunded.reason, 'out_of_stock');
      const row = await orderRow(refunded.orderId);
      assert.equal(row.status, 'cancelled');
      assert.ok(row.paidAt && row.cancelledAt, 'shows money arrived and the order was cancelled: a refund is owed');
      assert.equal(await stock(), 0);
      assert.equal(await eventsFor(refunded.orderId), 1, 'the event is still recorded when stock runs out');
    });

    it('expiry cancels only orders unpaid for 30 minutes', async () => {
      const old = await newOrder({ minutesAgo: 31 });
      const recent = await newOrder({ minutesAgo: 5 });
      const paidOld = await newOrder({ minutesAgo: 31 });
      await setStock(5);
      await handlePaymentEvent(database.db, event(paidOld));
      assert.ok((await expireUnpaid(database.db)) >= 1);
      assert.equal((await orderRow(old.id)).status, 'cancelled');
      assert.ok((await orderRow(old.id)).cancelledAt);
      assert.equal((await orderRow(recent.id)).status, 'pending_payment');
      assert.equal((await orderRow(paidOld.id)).status, 'paid');
    });

    it('a payment arriving after expiry cancelled the order is kept on record and refunded', async () => {
      await setStock(5);
      const order = await newOrder({ minutesAgo: 31 });
      await expireUnpaid(database.db);
      assert.deepEqual(await handlePaymentEvent(database.db, event(order)), { result: 'refund', orderId: order.id, reason: 'cancelled' });
      const row = await orderRow(order.id);
      assert.equal(row.status, 'cancelled', 'stays cancelled');
      assert.ok(row.paidAt, 'the payment is on record for the refund');
      assert.equal(await stock(), 5, 'nothing taken for a cancelled order');
    });

    it('payments landing while expiry runs: every order ends paid, or cancelled with a refund, never charged and silently cancelled', async () => {
      await setStock(100);
      const batch = await Promise.all(Array.from({ length: 20 }, () => newOrder({ minutesAgo: 31 })));
      const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      // Payments arrive at random moments over 30 ms while expiry runs at 15 and 25 ms, so some land
      // before it, some after, and some while it's running.
      const [outcomes] = await Promise.all([
        Promise.all(batch.map(async (order) => (await wait(Math.random() * 30), handlePaymentEvent(database.db, event(order))))),
        ...[15, 25].map(async (ms) => (await wait(ms), expireUnpaid(database.db))),
      ]);
      for (const [i, outcome] of outcomes.entries()) {
        const row = await orderRow(batch[i]!.id);
        if (outcome.result === 'paid') {
          assert.equal(row.status, 'paid', `${row.id}: paid means paid`);
          assert.equal(row.cancelledAt, null);
        } else {
          assert.deepEqual(outcome, { result: 'refund', orderId: row.id, reason: 'cancelled' }, `${row.id}: lost to expiry, so refunded`);
          assert.equal(row.status, 'cancelled');
          assert.ok(row.paidAt, 'the payment is on record for the refund');
        }
      }
      const paid = outcomes.filter((o) => o.result === 'paid').length;
      assert.equal(await stock(), 100 - paid, 'stock taken only for paid orders');
    });

    it('expiry skips an order a webhook is paying at that moment', { skip: !backend.url && 'needs real concurrent connections' }, async () => {
      await setStock(5);
      const order = await newOrder({ minutesAgo: 31 });
      // Hold the order's lock as the webhook does, then run expiry from another connection.
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      let locked!: () => void;
      const lockTaken = new Promise<void>((resolve) => (locked = resolve));
      const webhook = withAccess(database.db, { paymentReference: order.reference }, async (tx) => {
        await tx.select().from(orders).where(eq(orders.id, order.id)).for('update');
        locked();
        await held;
      });
      await lockTaken;
      const started = Date.now();
      await expireUnpaid(database.db);
      assert.ok(Date.now() - started < 2000, 'expiry didn\'t wait for the lock');
      release();
      await webhook;
      assert.equal((await orderRow(order.id)).status, 'pending_payment', 'left for the webhook to settle');
      assert.equal((await handlePaymentEvent(database.db, event(order))).result, 'paid');
    });

    it('only allows the documented status changes', async () => {
      const order = await newOrder();
      await database.asOwner(async (db) => {
        assert.equal(await moveOrder(db, order.id, 'shipped'), null, 'pending_payment → shipped is refused');
        assert.equal((await moveOrder(db, order.id, 'paid'))?.status, 'paid');
        assert.equal(await moveOrder(db, order.id, 'payment_failed'), null, 'paid → payment_failed is refused');
        assert.equal(await moveOrder(db, order.id, 'paid'), null, 'paid → paid is refused (no double apply)');
      });
    });

    it('the webhook and the expiry job see only what they need', async () => {
      const mine = await newOrder();
      const other = await newOrder();
      const seen = await withAccess(database.db, { paymentReference: mine.reference }, (tx) => tx.select({ id: orders.id }).from(orders));
      assert.deepEqual(seen.map((o) => o.id), [mine.id], 'the webhook sees only its own order');
      // The expiry job can't change a paid order, even if asked to.
      await setStock(5);
      await handlePaymentEvent(database.db, event(other));
      await withAccess(database.db, { job: 'expire_unpaid' }, (tx) =>
        tx.update(orders).set({ status: 'cancelled' }).where(eq(orders.id, other.id)),
      );
      assert.equal((await orderRow(other.id)).status, 'paid');
    });
  });
}
