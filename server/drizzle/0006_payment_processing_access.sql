-- Row access for the two things that change orders without a shopper signed in (src/modules/payments).
-- Each is as narrow as the job allows.
--
--   app.payment_reference   set by the payment webhook, once the provider's signature is verified:
--                           it can read and update only the order that payment belongs to.
--   app.job = 'expire_unpaid'   the scheduled job: it can only cancel orders still awaiting payment.
--                           It can also read cancelled orders, because PostgreSQL requires an updated
--                           row to stay visible to the session that changed it.

CREATE POLICY "orders_payment_read" ON "orders" FOR SELECT
  USING ("payment_reference" = app_setting('app.payment_reference'));--> statement-breakpoint
CREATE POLICY "orders_payment_update" ON "orders" FOR UPDATE
  USING ("payment_reference" = app_setting('app.payment_reference'))
  WITH CHECK ("payment_reference" = app_setting('app.payment_reference'));--> statement-breakpoint

CREATE POLICY "orders_expire_read" ON "orders" FOR SELECT
  USING (app_setting('app.job') = 'expire_unpaid' AND "status" IN ('pending_payment', 'cancelled'));--> statement-breakpoint
CREATE POLICY "orders_expire_update" ON "orders" FOR UPDATE
  USING (app_setting('app.job') = 'expire_unpaid' AND "status" = 'pending_payment')
  WITH CHECK (app_setting('app.job') = 'expire_unpaid' AND "status" = 'cancelled');
