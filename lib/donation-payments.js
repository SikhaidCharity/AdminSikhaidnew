// Paying for a website donation with Razorpay (see lib/razorpay.js). Server-only.
// 1. startPayment: the website sends the donation; it is checked, kept here with a new Razorpay order
//    (v2_payOrders, status "open"), and the order goes back to the website's checkout.
// 2. confirmPayment: after paying, the website sends the order id, payment id and signature. The
//    signature is checked, Razorpay is asked for the payment (right order, right amount, captured), and
//    only then is the donation saved as paid, linked to the donor's account, and the receipt / 80G sent.
// 3. sweepOpenOrders: if the donor paid but closed the page before step 2, this finds the payment at
//    Razorpay and records it anyway. It runs with the admin's live check and the daily job.
// The same payment is only ever recorded once.
import { v2Collection } from './firebase';
import { afterDonation } from './certificates';
import { donorIdFor, recordDonation } from './donors';
import { cleanDonation, findItem, putItem } from './local-store';
import { cleanTracking, sendPurchase } from './meta-capi';
import {
  PayError, capturePayment, createOrder, createPlan, createSubscription, fetchPayment, fetchSubscription, orderPayments,
  razorpayKeyId, razorpayReady, signatureValid, subscriptionInvoices, subscriptionSignatureValid,
} from './razorpay';

const orders = () => v2Collection('payOrders');
const MAX_INR = 1000000; // ₹10 lakh per donation through the website
const MINOR = 100; // paise, cents, fils…
const SWEEP_AFTER_MS = 5 * 60000; // give the donor's own page 5 minutes first
const GIVE_UP_AFTER_MS = 3 * 864e5;

export async function startPayment(body, request) {
  if (!razorpayReady()) throw new PayError('Online payment is not available right now. Please try again shortly.', 503);
  const donation = cleanDonation(body);
  if (!donation) throw new PayError('Some donation details are missing.');
  if (donation.isMonthly) throw new PayError('Monthly giving is set up on its own page.');
  if (!donation.donor.name || !(donation.donor.phone || donation.donor.email)) throw new PayError('Please add your name and mobile number.');

  const intl = donation.international;
  const currency = intl ? donation.currency : 'INR';
  const total = intl ? donation.foreignTotal : donation.grandTotal;
  if (!(total >= 1)) throw new PayError('Please enter an amount.');
  if (donation.grandTotal > MAX_INR) throw new PayError('For gifts above ₹10,00,000 please contact us directly.');
  const amount = Math.round(total * MINOR);

  const order = await createOrder({
    amount,
    currency,
    receipt: `web-${Date.now()}`,
    notes: {
      source: 'new-website',
      cause: donation.cause.slice(0, 200),
      name: donation.donor.name.slice(0, 200),
      phone: donation.donor.phone,
      email: donation.donor.email.slice(0, 200),
    },
  });
  // Meta browser / click ids and the donor's IP and browser, only for the Conversions API (lib/meta-capi.js).
  const tracking = cleanTracking(body, request);
  await orders().doc(order.id).set({ status: 'open', donation, amount, currency, tracking, createdAt: new Date().toISOString() });
  return { orderId: order.id, keyId: razorpayKeyId(), amount, currency };
}

// Saves a checked, captured payment as a paid donation. Returns { donation, isNew }.
async function recordPaid(orderId, saved, payment) {
  const existing = await findItem('donations', 'razorpayPaymentId', payment.id);
  if (existing) return { donation: existing, isNew: false };
  const now = new Date().toISOString();
  const donation = {
    ...saved.donation,
    id: payment.id,
    receiptNo: payment.id,
    paymentStatus: 'paid',
    paymentMethod: payment.method || saved.donation.paymentMethod || '',
    razorpayPaymentId: payment.id,
    razorpayOrderId: orderId,
    source: 'website',
    createdAt: now,
    updatedAt: now,
  };
  donation.donorId = donorIdFor(donation.donor);
  await putItem('donations', donation.id, donation, now);
  await orders().doc(orderId).set({ ...saved, status: 'paid', paidWith: payment.id, paidAt: now });
  await recordDonation(donation).catch((e) => console.error('Donor account not updated:', e));
  return { donation, isNew: true };
}

// Razorpay's own record must match the order we made; capture it if the account doesn't auto-capture.
async function checkedPayment(orderId, saved, payment) {
  if (payment.order_id !== orderId || payment.amount !== saved.amount || payment.currency !== saved.currency) {
    throw new PayError('This payment does not match the donation.', 400);
  }
  if (payment.status === 'authorized') return capturePayment(payment.id, saved.amount, saved.currency);
  return payment;
}

export async function confirmPayment({ orderId, paymentId, signature }) {
  if (!razorpayReady()) throw new PayError('Online payment is not available right now.', 503);
  if (!orderId || !paymentId || !signatureValid(orderId, paymentId, signature)) {
    throw new PayError('We could not confirm this payment. If money was taken, it will be refunded automatically.', 400);
  }
  const existing = await findItem('donations', 'razorpayPaymentId', paymentId);
  if (existing) return { donation: existing, isNew: false };

  const saved = (await orders().doc(orderId).get()).data();
  if (!saved) throw new PayError('This payment does not match a donation started on our website.', 404);
  const payment = await checkedPayment(orderId, saved, await fetchPayment(paymentId));
  if (payment.status !== 'captured') throw new PayError('The payment has not gone through yet.', 402);
  return recordPaid(orderId, saved, payment);
}

// Orders still open after a few minutes: ask Razorpay whether they were paid, and record those.
export async function sweepOpenOrders() {
  if (!razorpayReady()) return { checked: 0, recorded: 0 };
  const now = Date.now();
  const open = (await orders().where('status', '==', 'open').get()).docs
    // Monthly sign-ups have their own check (sweepSubscriptions).
    .filter((d) => d.data().kind !== 'subscription' && now - Date.parse(d.data().createdAt || 0) > SWEEP_AFTER_MS);
  let recorded = 0;
  for (const doc of open) {
    const saved = doc.data();
    try {
      const payments = (await orderPayments(doc.id)).items || [];
      const paid = payments.find((p) => p.status === 'captured') || payments.find((p) => p.status === 'authorized');
      if (paid) {
        const payment = await checkedPayment(doc.id, saved, paid);
        if (payment.status === 'captured') {
          const { donation, isNew } = await recordPaid(doc.id, saved, payment);
          if (isNew) {
            recorded += 1;
            await afterPaid(donation);
          }
          continue;
        }
      }
      if (now - Date.parse(saved.createdAt || 0) > GIVE_UP_AFTER_MS) await doc.ref.update({ status: 'abandoned' });
    } catch (e) {
      console.error('Open order check failed', doc.id, e.message);
    }
  }
  return { checked: open.length, recorded };
}

// Meta "Purchase" from the server for a just-paid donation, with what the website sent at the order.
// A monthly charge's details are kept under its subscription id instead.
async function tellMeta(donation) {
  const key = donation.razorpayOrderId || donation.razorpaySubscriptionId;
  const ref = key ? orders().doc(key) : null;
  const tracking = ref ? (await ref.get()).data()?.tracking : null;
  const result = await sendPurchase(donation, tracking || {});
  if (ref && result.reason !== 'no token') await ref.update({ metaCapi: { ...result, at: new Date().toISOString() } }).catch(() => {});
}

// The receipt and 80G (WhatsApp) for a just-paid donation, and the Meta conversion
// (for monthly giving, only the first month counts as a new conversion).
export const afterPaid = (donation) => Promise.all([
  afterDonation(donation).catch((e) => console.error('Receipt / 80G failed:', e)),
  !(donation.cycleNumber > 1) && tellMeta(donation).catch((e) => console.error('Meta CAPI failed:', e)),
]);

// ── Monthly giving (Razorpay Subscriptions) ─────────────────────────────────────────────────────────
// 1. startSubscription: the website sends the donation (isMonthly). A Razorpay plan for that monthly
//    amount is found or made (v2_payPlans), a subscription is made, and it is kept in v2_payOrders
//    (kind "subscription", status "open"). The website opens Razorpay's checkout with it.
// 2. confirmSubscription: once the donor approves UPI AutoPay / the card mandate, the first month is
//    charged. The website sends payment id + signature; we check both with Razorpay, then save
//    - the sign-up ("monthly_<subscription id>", isMonthly, paymentStatus "mandate": Monthly Donations), and
//    - the first month as a paid donation (recurringCharge, cycleNumber 1), with receipt and 80G.
// 3. sweepSubscriptions: every few hours per subscription, the paid monthly bills are read from Razorpay
//    and each new month is saved as a paid donation (receipt and 80G sent), and the sign-up's status
//    (active / paused / cancelled) is updated. Runs with the admin's live check and the daily job.
const plans = () => v2Collection('payPlans');
const MONTHS = 120; // the mandate runs for up to 10 years, or until the donor stops it
const SUB_CHECK_EVERY_MS = 6 * 3600000;
const SUB_STATUS = { created: 'pending', authenticated: 'pending', active: 'active', pending: 'active', halted: 'paused', paused: 'paused', cancelled: 'cancelled', completed: 'cancelled', expired: 'cancelled' };

async function monthlyPlanFor(amount) {
  const ref = plans().doc(`INR-${amount}`);
  const saved = (await ref.get()).data();
  if (saved?.planId) return saved.planId;
  const plan = await createPlan({
    amount,
    currency: 'INR',
    name: `SikhAid monthly donation ₹${(amount / 100).toLocaleString('en-IN')}`,
    notes: { source: 'new-website' },
  });
  await ref.set({ planId: plan.id, amount, currency: 'INR', createdAt: new Date().toISOString() });
  return plan.id;
}

export async function startSubscription(body, request) {
  if (!razorpayReady()) throw new PayError('Online payment is not available right now. Please try again shortly.', 503);
  const donation = cleanDonation(body);
  if (!donation) throw new PayError('Some donation details are missing.');
  if (!donation.isMonthly) throw new PayError('This is not a monthly donation.');
  if (donation.international) throw new PayError('Monthly giving is available in rupees only.');
  if (!donation.donor.name || !donation.donor.phone) throw new PayError('Please add your name and mobile number.');
  if (!(donation.grandTotal >= 1)) throw new PayError('Please enter an amount.');
  if (donation.grandTotal > 100000) throw new PayError('For monthly gifts above ₹1,00,000 please contact us directly.');
  const amount = Math.round(donation.grandTotal * MINOR);

  const subscription = await createSubscription({
    planId: await monthlyPlanFor(amount),
    totalCount: MONTHS,
    notes: {
      source: 'new-website',
      cause: donation.cause.slice(0, 200),
      name: donation.donor.name.slice(0, 200),
      phone: donation.donor.phone,
      email: donation.donor.email.slice(0, 200),
    },
  });
  const tracking = cleanTracking(body, request);
  await orders().doc(subscription.id).set({
    kind: 'subscription', status: 'open', donation, amount, currency: 'INR', tracking, createdAt: new Date().toISOString(),
  });
  return { subscriptionId: subscription.id, keyId: razorpayKeyId(), amount, currency: 'INR' };
}

// One month's captured payment, saved as a paid donation. Returns { donation, isNew }.
async function recordCharge(subscriptionId, saved, payment, cycleNumber) {
  const existing = await findItem('donations', 'razorpayPaymentId', payment.id);
  if (existing) return { donation: existing, isNew: false };
  const paidAt = payment.created_at ? new Date(payment.created_at * 1000).toISOString() : new Date().toISOString();
  const donation = {
    ...saved.donation,
    isMonthly: false,
    recurringCharge: true,
    cycleNumber,
    id: payment.id,
    receiptNo: payment.id,
    paymentStatus: 'paid',
    mandateStatus: '',
    paymentMethod: payment.method || saved.donation.paymentMethod || '',
    razorpayPaymentId: payment.id,
    razorpayOrderId: '',
    razorpaySubscriptionId: subscriptionId,
    source: 'website',
    createdAt: paidAt,
    updatedAt: paidAt,
  };
  donation.donorId = donorIdFor(donation.donor);
  await putItem('donations', donation.id, donation, paidAt);
  await recordDonation(donation).catch((e) => console.error('Donor account not updated:', e));
  return { donation, isNew: true };
}

// The sign-up row on Monthly Donations (made once, then its status and count kept up to date).
async function saveSignup(subscriptionId, saved, { mandateStatus, paidCount, lastPaymentId }) {
  const id = `monthly_${subscriptionId}`;
  const now = new Date().toISOString();
  const existing = await findItem('donations', 'id', id);
  const row = {
    ...(existing || {
      ...saved.donation,
      id,
      receiptNo: subscriptionId,
      isMonthly: true,
      paymentStatus: 'mandate',
      razorpayOrderId: '',
      razorpaySubscriptionId: subscriptionId,
      source: 'website',
      donorId: donorIdFor(saved.donation.donor),
      createdAt: saved.createdAt || now,
    }),
    mandateStatus,
    paidCount,
    // Not razorpayPaymentId: that would make the month's own payment look already recorded.
    ...(lastPaymentId && { lastPaymentId }),
    updatedAt: now,
  };
  await putItem('donations', id, row, row.createdAt);
}

export async function confirmSubscription({ subscriptionId, paymentId, signature }) {
  if (!razorpayReady()) throw new PayError('Online payment is not available right now.', 503);
  if (!subscriptionId || !paymentId || !subscriptionSignatureValid(paymentId, subscriptionId, signature)) {
    throw new PayError('We could not confirm this payment. If money was taken, it will be refunded automatically.', 400);
  }
  const ref = orders().doc(subscriptionId);
  const saved = (await ref.get()).data();
  if (!saved || saved.kind !== 'subscription') throw new PayError('This payment does not match a donation started on our website.', 404);

  let payment = await fetchPayment(paymentId);
  if (payment.amount !== saved.amount || payment.currency !== saved.currency) throw new PayError('This payment does not match the donation.', 400);
  if (payment.status === 'authorized') payment = await capturePayment(payment.id, saved.amount, saved.currency);
  if (payment.status !== 'captured') throw new PayError('The payment has not gone through yet.', 402);

  const result = await recordCharge(subscriptionId, saved, payment, 1);
  await saveSignup(subscriptionId, saved, { mandateStatus: 'active', paidCount: 1, lastPaymentId: payment.id });
  await ref.set({ ...saved, status: 'active', paidWith: payment.id, paidAt: new Date().toISOString(), checkedAt: new Date().toISOString() });
  return result;
}

// Monthly sign-ups: record new monthly charges and the mandate's status. Each is asked at Razorpay at
// most every few hours (open ones after a few minutes), so the admin's frequent live check stays light.
export async function sweepSubscriptions() {
  if (!razorpayReady()) return { checked: 0, recorded: 0 };
  const now = Date.now();
  const due = (await orders().where('kind', '==', 'subscription').get()).docs.filter((d) => {
    const x = d.data();
    if (x.status === 'open') return now - Date.parse(x.createdAt || 0) > SWEEP_AFTER_MS && now - Date.parse(x.checkedAt || 0) > SWEEP_AFTER_MS;
    return x.status === 'active' && now - Date.parse(x.checkedAt || 0) > SUB_CHECK_EVERY_MS;
  });
  let recorded = 0;
  for (const doc of due) {
    const saved = doc.data();
    try {
      const [sub, invoices] = await Promise.all([fetchSubscription(doc.id), subscriptionInvoices(doc.id)]);
      const paid = (invoices.items || [])
        .filter((inv) => inv.status === 'paid' && inv.payment_id)
        .sort((a, b) => (a.paid_at || a.created_at || 0) - (b.paid_at || b.created_at || 0));
      for (const [i, inv] of paid.entries()) {
        const payment = await fetchPayment(inv.payment_id);
        if (payment.status !== 'captured' || payment.currency !== saved.currency) continue;
        const { donation, isNew } = await recordCharge(doc.id, saved, payment, i + 1);
        if (isNew) {
          recorded += 1;
          await afterPaid(donation);
        }
      }
      const mandateStatus = SUB_STATUS[sub.status] || 'pending';
      const update = { checkedAt: new Date().toISOString(), razorpayStatus: sub.status || '' };
      if (paid.length) {
        await saveSignup(doc.id, saved, { mandateStatus, paidCount: paid.length, lastPaymentId: paid[paid.length - 1].payment_id });
        update.status = mandateStatus === 'cancelled' ? 'ended' : 'active';
      } else if (saved.status === 'open' && now - Date.parse(saved.createdAt || 0) > GIVE_UP_AFTER_MS) {
        update.status = 'abandoned';
      }
      await doc.ref.update(update);
    } catch (e) {
      console.error('Monthly sign-up check failed', doc.id, e.message);
    }
  }
  return { checked: due.length, recorded };
}
