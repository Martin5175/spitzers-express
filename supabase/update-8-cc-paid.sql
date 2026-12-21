-- Update 8: jobs from the old sheet that say "CC" were paid by credit card.
-- Records a Card payment for what each of those jobs still owes, so they show as paid.
-- Only touches imported jobs whose sheet notes say "CC" and that have no payment yet.
-- Safe to run more than once (a job that is already paid is skipped).

with cc_jobs as (
  select gen_random_uuid() as pay_id, j.id as job_id, j.customer_id, j.job_date, m.balance
  from jobs j
  join job_money m on m.job_id = j.id
  where j.source = 'import'
    and j.notes ~* '(Payment note|Other notes):[^\n]*\mcc\M'
    and m.paid = 0
    and m.balance > 0.004
    and j.customer_id is not null
),
new_pays as (
  insert into payments (id, customer_id, amount, method, received_on, note)
  select pay_id, customer_id, balance, 'Card', job_date, 'From sheet: "CC" (paid by credit card)'
  from cc_jobs
  returning id
)
insert into payment_allocations (payment_id, job_id, amount)
select c.pay_id, c.job_id, c.balance
from cc_jobs c join new_pays p on p.id = c.pay_id
returning job_id, amount;
