// Runs the real server against in-memory stand-ins for MongoDB, Stripe and Firebase.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const jwt = require('jsonwebtoken');

process.env.ACCESS_TOKEN_SECRET = 'test-secret';
process.env.STRIPE_SECRET_KEY = 'unused';
process.env.PORT = '5099';

const store = { users: [], allMsg: [], comments: [], notification: [] };
const id = (n) => String(n).padStart(24, '0');
const match = (doc, q) => Object.entries(q).every(([k, v]) => String(doc[k]) === String(v));
const indexes = {};
let lastId = 900;
let databaseDown = false;
// Like MongoDB: _id is always unique, other fields only after a unique index is created.
const assertUnique = (name, rows, doc) => {
  for (const fields of [['_id'], ...(indexes[name] ?? [])]) {
    if (rows.some((r) => fields.every((f) => String(r[f]) === String(doc[f])))) {
      throw Object.assign(new Error('duplicate key'), { code: 11000 });
    }
  }
};
// Every call fails while databaseDown is true.
const collection = (name) => new Proxy(workingCollection(name), {
  get: (target, method) => (...args) => {
    if (!databaseDown) return target[method](...args);
    const fail = async () => { throw new Error('database is down'); };
    if (method !== 'find') return fail();
    const cursor = { sort: () => cursor, skip: () => cursor, limit: () => cursor, toArray: fail };
    return cursor;
  },
});
const workingCollection = (name) => {
  const rows = (store[name] ??= []);
  return {
    createIndex: async (keys, { unique } = {}) => { if (unique) (indexes[name] ??= []).push(Object.keys(keys)); },
    findOne: async (q) => rows.find((d) => match(d, q)) ?? null,
    insertOne: async (d) => {
      const doc = { _id: id(++lastId), ...d };
      assertUnique(name, rows, doc);
      rows.push(doc);
      return { insertedId: 'x' };
    },
    updateOne: async (q, u) => {
      const d = rows.find((r) => match(r, q));
      if (d) {
        Object.assign(d, u.$set);
        for (const [k, n] of Object.entries(u.$inc ?? {})) d[k] = (d[k] ?? 0) + n;
      }
      return { matchedCount: d ? 1 : 0, modifiedCount: d ? 1 : 0 };
    },
    deleteMany: async (q) => { for (let i = rows.length - 1; i >= 0; i--) if (match(rows[i], q)) rows.splice(i, 1); return {}; },
    deleteOne: async (q) => { const i = rows.findIndex((r) => match(r, q)); if (i >= 0) rows.splice(i, 1); return { deletedCount: i >= 0 ? 1 : 0 }; },
    countDocuments: async (q = {}) => rows.filter((r) => match(r, q)).length,
    find: (q = {}) => {
      const cursor = { sort: () => cursor, skip: () => cursor, limit: () => cursor, toArray: async () => rows.filter((r) => match(r, q)) };
      return cursor;
    },
  };
};
class MongoClient {
  async connect() {}
  db() { return { collection, command: async () => ({}) }; }
}
const payments = {
  paid: { status: 'succeeded', amount: 10000, currency: 'usd', metadata: { email: 'user@x.com' } },
  cheap: { status: 'succeeded', amount: 100, currency: 'usd', metadata: { email: 'user@x.com' } },
  other: { status: 'succeeded', amount: 10000, currency: 'usd', metadata: { email: 'someone@x.com' } },
};
let created;
let createdKeys = [];
const stubs = {
  mongodb: { ...require('mongodb'), MongoClient },
  stripe: () => ({ paymentIntents: {
    retrieve: async (key) => {
      if (key === 'offline') throw Object.assign(new Error('offline'), { type: 'StripeConnectionError' });
      if (!payments[key]) throw Object.assign(new Error('missing'), { type: 'StripeInvalidRequestError' });
      return payments[key];
    },
    create: async (args, { idempotencyKey }) => {
      created = args;
      createdKeys.push(idempotencyKey);
      const key = `pi_${idempotencyKey}`;
      payments[key] ??= { ...args, id: key, status: 'requires_payment_method', client_secret: `secret_${key}` };
      return payments[key];
    },
  } }),
  'firebase-admin/app': { initializeApp() {} },
  'firebase-admin/auth': { getAuth: () => ({ verifyIdToken: async (t) => {
    if (!t.startsWith('ok:')) throw new Error('bad token');
    const [email, name] = t.slice(3).split('|');
    return { email, name };
  } }) },
};
const load = Module._load;
Module._load = function (name, ...rest) { return stubs[name] ?? load.call(this, name, ...rest); };
require('../index.js');

const call = async (method, path, body, email) => {
  const headers = { 'content-type': 'application/json' };
  if (email) headers.authorization = `Bearer ${jwt.sign({ email }, 'test-secret')}`;
  const res = await fetch(`http://localhost:5099${path}`, { method, headers, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
};

test.before(async () => {
  store.users.push({ _id: id(1), email: 'admin@x.com', role: 'admin' }, { _id: id(2), email: 'user@x.com' });
  store.allMsg.push({ _id: id(10), email: 'user@x.com' }, { _id: id(11), email: 'someone@x.com' });
  store.comments.push({ _id: id(20), userEmail: 'user@x.com' }, { _id: id(21), userEmail: 'someone@x.com' });
  for (let i = 0; i < 50; i++) {
    try { await fetch('http://localhost:5099/'); return; } catch { await new Promise((r) => setTimeout(r, 50)); }
  }
});
test.after(() => setImmediate(() => process.exit()));

test('a token needs a valid Firebase ID token', async () => {
  assert.equal((await call('POST', '/jwt', { email: 'admin@x.com' })).status, 401);
  assert.equal((await call('POST', '/jwt', { idToken: 'forged' })).status, 401);
  const ok = await call('POST', '/jwt', { idToken: 'ok:user@x.com', email: 'admin@x.com' });
  assert.equal(jwt.verify(ok.body.token, 'test-secret').email, 'user@x.com');
});

test('sign-up cannot set a role or membership', async () => {
  await call('POST', '/users', { idToken: 'ok:new@x.com', name: 'N', role: 'superadmin', membership: 'member' });
  const saved = store.users.find((u) => u.email === 'new@x.com');
  assert.equal(saved.role, undefined);
  assert.equal(saved.membership, undefined);
});

test('writes need a signed-in user', async () => {
  for (const [m, p] of [['POST', '/comments'], ['POST', '/notification'], ['POST', '/create-payment-intent'],
    ['PATCH', `/allMsg/upvote/${id(10)}`], ['PATCH', `/allMsg/downvote/${id(10)}`], ['PATCH', `/allMsg/commentsCount/${id(10)}`]]) {
    assert.equal((await call(m, p, {})).status, 401, p);
  }
});

test('only admins can send notifications', async () => {
  assert.equal((await call('POST', '/notification', { a: 1 }, 'user@x.com')).status, 403);
  assert.equal((await call('POST', '/notification', { a: 1 }, 'admin@x.com')).status, 200);
});

test('comments are saved under the signed-in email', async () => {
  await call('POST', '/comments', { postId: id(10), text: 'hi', userEmail: 'admin@x.com' }, 'user@x.com');
  assert.equal(store.comments.at(-1).userEmail, 'user@x.com');
});

test('users delete only their own content, admins delete any', async () => {
  for (const [path, own, other] of [['allMsg', 10, 11], ['comments', 20, 21]]) {
    assert.equal((await call('DELETE', `/${path}/${id(other)}`, null, 'user@x.com')).status, 403);
    assert.equal((await call('DELETE', `/${path}/${id(own)}`, null, 'user@x.com')).status, 200);
    assert.equal((await call('DELETE', `/${path}/${id(other)}`, null, 'admin@x.com')).status, 200);
  }
});

test('membership needs the full payment by the same user', async () => {
  const patch = (body, who = 'user@x.com') => call('PATCH', '/users/user@x.com', body, who);
  assert.equal((await patch({})).status, 400);
  assert.equal((await patch({ paymentIntentId: 'missing' })).status, 400);
  assert.equal((await patch({ paymentIntentId: 'cheap' })).status, 402);
  assert.equal((await patch({ paymentIntentId: 'other' })).status, 402);
  assert.equal((await patch({ paymentIntentId: 'paid' }, 'admin@x.com')).status, 403);
  assert.equal((await patch({ paymentIntentId: 'paid' })).body.modifiedCount, 1);
});

test('the server sets the price', async () => {
  await call('POST', '/create-payment-intent', { price: 0.01 }, 'buyer@x.com');
  assert.equal(created.amount, 10000);
  assert.equal(created.metadata.email, 'buyer@x.com');
});

test('the comment count follows adds and deletes, and replies go with their parent', async () => {
  store.allMsg.push({ _id: id(12), email: 'someone@x.com', commentsCount: 7 });
  const post = store.allMsg.at(-1);
  await call('POST', '/comments', { postId: id(12), text: 'a' }, 'user@x.com');
  assert.equal(post.commentsCount, 1);
  const parent = store.comments.at(-1);
  parent._id = id(30);
  await call('POST', '/comments', { postId: id(12), parentId: id(30), text: 'b' }, 'admin@x.com');
  assert.equal(post.commentsCount, 2);
  assert.equal((await call('DELETE', `/comments/${id(30)}`, null, 'user@x.com')).status, 200);
  assert.equal(post.commentsCount, 0);
  assert.equal(store.comments.some((c) => c.postId === id(12)), false);
});

test('emails are not exposed to visitors or other users', async () => {
  await call('POST', '/comments', { postId: id(12), text: 'c' }, 'user@x.com');
  const posts = await call('GET', '/allMsg');
  const one = await call('GET', `/allMsg/${id(12)}`);
  const comments = await call('GET', `/comments?postId=${id(12)}`);
  assert.doesNotMatch(JSON.stringify([posts.body, one.body, comments.body]), /@x\.com/);
  assert.equal(comments.body[0].isMine, false);
  assert.equal((await call('GET', `/comments?postId=${id(12)}`, null, 'user@x.com')).body[0].isMine, true);
  assert.deepEqual((await call('GET', '/users', null, 'user@x.com')).body.map((u) => u.email), ['user@x.com']);
  assert.ok((await call('GET', '/users', null, 'admin@x.com')).body.length > 1);
});

test('my posts returns only my own', async () => {
  const mine = await call('GET', '/allMsg/mine', null, 'someone@x.com');
  assert.ok(mine.body.length > 0 && mine.body.every((p) => p.email === 'someone@x.com'));
  assert.equal((await call('GET', '/allMsg/mine')).status, 401);
});

test('odd input gets an answer instead of hanging', async () => {
  assert.equal((await call('GET', '/allMsg/not-an-id')).status, 400);
  assert.equal((await call('GET', '/allMsg?search=(((')).status, 200);
});

test('one vote per user per post, and changing sides moves the vote', async () => {
  const _id = 'abcdef'.padStart(24, '0');
  const post = { _id, email: 'someone@x.com', upvote: 7, downvote: 2 };
  store.allMsg.push(post);
  const vote = (type, who, key = _id) => call('PATCH', `/allMsg/${type}/${key}`, null, who);
  const totals = () => [post.upvote, post.downvote];

  assert.equal((await vote('upvote', 'user@x.com')).body.modifiedCount, 1);
  assert.deepEqual(totals(), [8, 2]);
  assert.equal((await vote('upvote', 'user@x.com')).status, 409);
  assert.equal((await vote('upvote', 'user@x.com', _id.toUpperCase())).status, 409);
  assert.deepEqual(totals(), [8, 2]);

  assert.equal((await vote('downvote', 'user@x.com')).body.moved, true);
  assert.deepEqual(totals(), [7, 3]);
  assert.equal((await vote('downvote', 'user@x.com')).status, 409);

  assert.equal((await vote('upvote', 'admin@x.com')).status, 200);
  assert.deepEqual(totals(), [8, 3]);
  assert.equal((await vote('upvote', 'user@x.com', id(999999))).status, 404);
});

test('quick repeated clicks count once, backed by a unique index', async () => {
  const post = { _id: id(41), email: 'someone@x.com', upvote: 0, downvote: 0 };
  store.allMsg.push(post);
  const clicks = await Promise.all(Array.from({ length: 5 }, () => call('PATCH', `/allMsg/upvote/${id(41)}`, null, 'user@x.com')));
  assert.equal(clicks.filter((c) => c.status === 200).length, 1);
  assert.equal(post.upvote, 1);
  assert.deepEqual(indexes.votes, [['postId', 'email']]);
});

test('a post keeps only known fields, and the server fills in the rest', async () => {
  store.users.push({ _id: id(50), email: 'writer@x.com', name: 'Writer', photo: 'w.png' });
  const res = await call('POST', '/allMsg', {
    title: ' Hello ', text: 'Body', tag: 'food', name: 'Admin', photo: 'admin.png', email: 'admin@x.com',
    upvote: 500, downvote: -5, commentsCount: 9, votesCount: 9, postTime: '1999', featured: true,
  }, 'writer@x.com');
  assert.equal(res.status, 200);
  const { _id, postTime, ...saved } = store.allMsg.at(-1);
  assert.deepEqual(saved, {
    title: 'Hello', text: 'Body', tag: 'food', name: 'Writer', photo: 'w.png', email: 'writer@x.com',
    upvote: 0, downvote: 0, commentsCount: 0,
  });
  assert.ok(Math.abs(Date.now() - new Date(postTime)) < 60000);
});

test('a post with missing, empty, too long or non-text fields is refused', async () => {
  const good = { title: 'T', text: 'B', tag: 'food' };
  const before = store.allMsg.length;
  for (const bad of [{ title: undefined }, { title: '  ' }, { text: { $gt: '' } }, { tag: ['food'] }, { title: 'x'.repeat(201) }, { text: 'x'.repeat(10001) }]) {
    assert.equal((await call('POST', '/allMsg', { ...good, ...bad }, 'writer@x.com')).status, 400);
  }
  assert.equal(store.allMsg.length, before);
});

test('a comment needs a real post, a real parent on that post, and uses the account name', async () => {
  store.allMsg.push({ _id: id(60), title: 'Real title' }, { _id: id(61), title: 'Other' });
  store.comments.push({ _id: id(62), postId: id(61), text: 'on the other post' });
  const send = (body) => call('POST', '/comments', { postId: id(60), text: 'hi', ...body }, 'writer@x.com');

  assert.equal((await send({ userName: 'Admin', userPhoto: 'a.png', postTitle: 'Fake', time: '1999', pinned: true })).status, 200);
  const { _id, time, ...saved } = store.comments.at(-1);
  assert.deepEqual(saved, {
    text: 'hi', userName: 'Writer', userPhoto: 'w.png', userEmail: 'writer@x.com',
    postTitle: 'Real title', postId: id(60), parentId: null,
  });
  assert.equal((await send({ parentId: _id })).status, 200);

  const before = store.comments.length;
  for (const bad of [{ text: ' ' }, { text: 5 }, { text: 'x'.repeat(5001) }, { postId: id(777) }, { postId: 'nope' }, { postId: { $ne: null } },
    { parentId: id(62) }, { parentId: id(777) }, { parentId: { $ne: null } }]) {
    assert.equal((await send(bad)).status, 400, JSON.stringify(bad).slice(0, 60));
  }
  assert.equal(store.comments.length, before);
});

test('a user record needs a verified token, and the email comes from it', async () => {
  const before = store.users.length;
  assert.equal((await call('POST', '/users', { email: 'victim@x.com', name: 'V' })).status, 401);
  assert.equal((await call('POST', '/users', { email: 'victim@x.com', idToken: 'forged' })).status, 401);
  assert.equal(store.users.length, before);

  const res = await call('POST', '/users', { idToken: 'ok:fresh@x.com', email: 'victim@x.com', name: 'Fresh', photo: 'f.png' });
  assert.ok(res.body.insertedId);
  const { _id, ...saved } = store.users.at(-1);
  assert.deepEqual(saved, { email: 'fresh@x.com', name: 'Fresh', photo: 'f.png' });
});

test('getting an API token also saves the user, once, and keeps role and membership', async () => {
  // Sign-up sends both requests at nearly the same time, and only the second one has the name.
  await Promise.all([
    call('POST', '/jwt', { idToken: 'ok:both@x.com' }),
    call('POST', '/users', { idToken: 'ok:both@x.com', name: 'Both' }),
    call('POST', '/jwt', { idToken: 'ok:both@x.com' }),
  ]);
  const saved = store.users.filter((u) => u.email === 'both@x.com');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].name, 'Both');

  Object.assign(saved[0], { role: 'admin', membership: 'member' });
  await call('POST', '/jwt', { idToken: 'ok:both@x.com|New Name' });
  assert.deepEqual([saved[0].name, saved[0].role, saved[0].membership], ['New Name', 'admin', 'member']);
});

test('saving a paid membership can be repeated, and a Stripe outage is not reported as a missing payment', async () => {
  payments.paid2 = { ...payments.paid, metadata: { email: 'payer@x.com' } };
  const patch = (paymentIntentId) => call('PATCH', '/users/payer@x.com', { paymentIntentId }, 'payer@x.com');
  assert.equal((await patch('offline')).status, 500);
  // This user has no record yet, and must still get what they paid for.
  assert.equal((await patch('paid2')).status, 200);
  assert.equal((await patch('paid2')).status, 200);
  assert.deepEqual(store.users.filter((u) => u.email === 'payer@x.com').map((u) => u.membership), ['member']);
  payments.refunded = { ...payments.paid2, latest_charge: { refunded: true } };
  assert.equal((await patch('refunded')).status, 402);
});

test('nobody is asked to pay twice', async () => {
  const start = () => call('POST', '/create-payment-intent', null, 'gold@x.com');
  const count = () => createdKeys.length;

  // Two tabs, and a later visit, all share one payment.
  const [a, b] = await Promise.all([start(), start()]);
  assert.ok(a.body.clientSecret);
  assert.equal(a.body.clientSecret, b.body.clientSecret);
  const made = count();
  assert.equal((await start()).body.clientSecret, a.body.clientSecret);
  assert.equal(count(), made);

  // Paid, but the membership was never saved: the next visit repairs it.
  const user = store.users.find((u) => u.email === 'gold@x.com');
  payments[user.paymentIntentId].status = 'processing';
  assert.equal((await start()).status, 409);
  assert.equal(user.membership, undefined);
  payments[user.paymentIntentId].status = 'succeeded';
  assert.equal((await start()).status, 409);
  assert.equal(user.membership, 'member');
  assert.equal((await start()).status, 409);
  assert.equal(count(), made);

  // A canceled payment can be started again.
  user.membership = undefined;
  payments[user.paymentIntentId].status = 'canceled';
  assert.notEqual((await start()).body.clientSecret, a.body.clientSecret);
});

test('every route answers 500 when the database fails, instead of hanging', async (t) => {
  databaseDown = true;
  t.after(() => { databaseDown = false; });
  const routes = [
    ['GET', '/users'], ['GET', '/users/admin/user@x.com'], ['GET', '/users/role/user@x.com'], ['GET', '/stats'],
    ['PATCH', `/users/admin/${id(1)}`], ['PATCH', `/users/remove-admin/${id(1)}`],
    ['GET', '/allMsg'], ['GET', '/allMsg/mine'], ['GET', `/allMsg/${id(1)}`], ['GET', '/allMsg/count/user@x.com'],
    ['PATCH', `/allMsg/commentsCount/${id(1)}`], ['DELETE', `/allMsg/${id(1)}`],
    ['GET', '/comments'], ['DELETE', `/comments/${id(1)}`],
    ['GET', '/notification'], ['POST', '/notification'],
  ];
  for (const [method, path] of routes) {
    const answer = await Promise.race([
      call(method, path, method === 'POST' ? {} : undefined, 'user@x.com'),
      new Promise((resolve) => setTimeout(resolve, 1000, { status: 'no answer' })),
    ]);
    assert.equal(answer.status, 500, `${method} ${path}`);
  }
});
