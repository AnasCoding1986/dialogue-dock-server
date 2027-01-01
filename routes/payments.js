const express = require('express');
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const { userCollection } = require('../db');
const { verifyToken } = require('../auth');
const { handle } = require('../helpers');
const { saveUser } = require('../users');

const router = express.Router();

// Set on the server so the browser cannot choose what a membership costs.
const MEMBERSHIP_PRICE_CENTS = 10000;

// Returns null when Stripe has no such payment. Other errors, such as Stripe being
// unreachable, are thrown, so a real payment is never reported as missing.
const findPayment = async (paymentIntentId) => {
  try {
    return await stripe.paymentIntents.retrieve(paymentIntentId, { expand: ['latest_charge'] });
  } catch (err) {
    if (err.type === 'StripeInvalidRequestError') return null;
    throw err;
  }
};

const isMembershipPayment = (payment, email) => payment?.amount === MEMBERSHIP_PRICE_CENTS
  && payment.currency === 'usd' && payment.metadata?.email === email;

const isPaid = (payment) => payment.status === 'succeeded' && !payment.latest_charge?.refunded;

// Safe to repeat: a second call for the same payment changes nothing.
const grantMembership = async (email, paymentIntentId) => {
  const update = { $set: { membership: 'member', paymentIntentId } };
  const result = await userCollection.updateOne({ email }, update);
  if (result.matchedCount) return result;
  await saveUser(email, {});
  return userCollection.updateOne({ email }, update);
};

router.patch('/users/:email', verifyToken, handle(async (req, res) => {
  const email = req.params.email;
  if (email !== req.decoded.email) {
    return res.status(403).send({ message: 'forbidden access' });
  }
  // Confirm with Stripe that this user really paid the full price.
  const { paymentIntentId } = req.body || {};
  if (typeof paymentIntentId !== 'string' || !paymentIntentId) {
    return res.status(400).send({ message: 'paymentIntentId is required' });
  }
  const payment = await findPayment(paymentIntentId);
  if (!payment) {
    return res.status(400).send({ message: 'payment not found' });
  }
  if (!isMembershipPayment(payment, email) || !isPaid(payment)) {
    return res.status(402).send({ message: 'payment not completed' });
  }
  res.send(await grantMembership(email, paymentIntentId));
}));

// Each user has one open payment at a time. It is remembered on their record, so someone
// who paid but did not get the membership receives it here instead of paying again.
router.post("/create-payment-intent", verifyToken, handle(async (req, res) => {
  const email = req.decoded.email;
  let user = await userCollection.findOne({ email });
  if (!user) {
    await saveUser(email, {});
    user = await userCollection.findOne({ email });
  }
  if (user.membership === 'member') {
    return res.status(409).send({ message: 'You already have a Gold membership.' });
  }

  const previous = user.paymentIntentId ? await findPayment(user.paymentIntentId) : null;
  if (isMembershipPayment(previous, email)) {
    if (isPaid(previous)) {
      await grantMembership(email, user.paymentIntentId);
      return res.status(409).send({ message: 'We found your earlier payment. Your Gold membership is now active.' });
    }
    if (previous.status === 'processing') {
      return res.status(409).send({ message: 'Your earlier payment is still being processed. Please check again in a few minutes.' });
    }
    if (previous.status.startsWith('requires_')) {
      return res.send({ clientSecret: previous.client_secret });
    }
  }

  // With the same key Stripe returns the same payment, so two open tabs cannot create two.
  const paymentIntent = await stripe.paymentIntents.create({
    amount: MEMBERSHIP_PRICE_CENTS,
    currency: "usd",
    payment_method_types: ['card'],
    metadata: { email }
  }, { idempotencyKey: `membership-${user._id}-${user.paymentIntentId || 'first'}` });
  await userCollection.updateOne({ email }, { $set: { paymentIntentId: paymentIntent.id } });
  res.send({ clientSecret: paymentIntent.client_secret });
}));

module.exports = router;
