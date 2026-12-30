// Runs the real server against a real MongoDB. Skipped unless TEST_MONGO_URL is set.
// The database it uses is deleted at the start, so never point this at real data.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const jwt = require('jsonwebtoken');
const mongodb = require('mongodb');

const url = process.env.TEST_MONGO_URL;
const local = /^mongodb:\/\/(localhost|127\.0\.0\.1)[:/]/.test(url ?? '');

test('with a real MongoDB', { skip: url ? false : 'TEST_MONGO_URL is not set' }, async (t) => {
  assert.ok(local, 'TEST_MONGO_URL must be a local database');
  process.env.ACCESS_TOKEN_SECRET = 'test-secret';
  process.env.STRIPE_SECRET_KEY = 'unused';
  process.env.PORT = '5098';

  // Only the address changes. The options, such as the strict Stable API, stay as in production.
  class LocalClient extends mongodb.MongoClient {
    constructor(_, options) { super(url, options); }
  }
  const stubs = {
    mongodb: { ...mongodb, MongoClient: LocalClient },
    'firebase-admin/app': { initializeApp: () => {} },
    'firebase-admin/auth': { getAuth: () => ({ verifyIdToken: async (token) => ({ email: token }) }) },
  };
  const load = Module._load;
  Module._load = (name, ...rest) => stubs[name] ?? load(name, ...rest);

  const admin = new mongodb.MongoClient(url);
  t.after(() => { setImmediate(() => process.exit()); });
  const db = admin.db('DialogueDock');
  await db.dropDatabase();

  // Data as the previous version of the server left it: totals, but no saved votes.
  const { insertedId } = await db.collection('allMsg').insertOne({ title: 'Old post', text: 'x', tag: 'food', email: 'author@x.com', upvote: 7, downvote: 2, postTime: '2026-01-01' });
  await db.collection('users').insertOne({ email: 'old@x.com', name: 'Old', role: 'admin' });

  require('../index.js');
  const call = async (method, path, body, email) => {
    const headers = { 'content-type': 'application/json' };
    if (email) headers.authorization = `Bearer ${jwt.sign({ email }, 'test-secret')}`;
    const res = await fetch(`http://localhost:5098${path}`, { method, headers, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  for (let i = 0; i < 100; i++) {
    try { await fetch('http://localhost:5098/'); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  const post = () => db.collection('allMsg').findOne({ _id: insertedId });
  const vote = (type, who) => call('PATCH', `/allMsg/${type}/${insertedId}`, null, who);

  await t.test('20 clicks at once count as one vote, on top of the old total', async () => {
    const clicks = await Promise.all(Array.from({ length: 20 }, () => vote('upvote', 'a@x.com')));
    assert.equal(clicks.filter((c) => c.status === 200).length, 1);
    assert.equal(clicks.filter((c) => c.status === 409).length, 19);
    assert.equal((await post()).upvote, 8);
    assert.equal(await db.collection('votes').countDocuments(), 1);
  });

  await t.test('the database itself refuses a second vote', async () => {
    const saved = await db.collection('votes').findOne({}, { projection: { _id: 0 } });
    await assert.rejects(db.collection('votes').insertOne(saved), { code: 11000 });
  });

  await t.test('changing sides moves the vote, also when clicked many times', async () => {
    await Promise.all(Array.from({ length: 10 }, () => vote('downvote', 'a@x.com')));
    const { upvote, downvote } = await post();
    assert.deepEqual([upvote, downvote], [7, 3]);
  });

  await t.test('many people voting at once are all counted', async () => {
    await Promise.all(Array.from({ length: 25 }, (_, i) => vote('upvote', `voter${i}@x.com`)));
    assert.equal((await post()).upvote, 32);
  });

  await t.test('signing in many times at once makes one user, and an old user keeps their role', async () => {
    const answers = await Promise.all(Array.from({ length: 15 }, () => call('POST', '/users', { idToken: 'new@x.com', name: 'New' })));
    assert.ok(answers.every((a) => a.status === 200));
    assert.equal(await db.collection('users').countDocuments({ email: 'new@x.com' }), 1);
    await call('POST', '/users', { idToken: 'old@x.com', name: 'Old', role: 'superadmin' });
    assert.equal((await db.collection('users').findOne({ email: 'old@x.com' })).role, 'admin');
  });

  await t.test('posts, search, comments and deleting work', async () => {
    const made = await call('POST', '/allMsg', { title: 'Find me (1+1)', text: 'Body', tag: 'food' }, 'new@x.com');
    assert.equal(made.status, 200);
    const id = made.body.insertedId;
    const found = await call('GET', `/allMsg?sort=popular&search=${encodeURIComponent('(1+1)')}`);
    assert.deepEqual(found.body.messages.map((m) => m._id), [id]);
    assert.equal((await call('POST', '/comments', { postId: id, text: 'hi' }, 'a@x.com')).status, 200);
    assert.equal((await call('GET', `/allMsg/${id}`)).body.commentsCount, 1);
    await call('PATCH', `/allMsg/upvote/${id}`, null, 'a@x.com');
    assert.equal((await call('DELETE', `/allMsg/${id}`, null, 'new@x.com')).status, 200);
    assert.equal(await db.collection('comments').countDocuments({ postId: id }), 0);
    assert.equal(await db.collection('votes').countDocuments({ postId: id }), 0);
  });

  await t.test('the monthly limit for free users still works', async () => {
    const send = () => call('POST', '/allMsg', { title: 'T', text: 'B', tag: 'food' }, 'limit@x.com');
    for (let i = 0; i < 5; i++) assert.equal((await send()).status, 200);
    assert.equal((await send()).status, 403);
  });
});
