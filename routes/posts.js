const express = require('express');
const { ObjectId } = require('mongodb');
const { userCollection, allMsgCollection, commentsCollection, votesCollection } = require('../db');
const { verifyToken, isAdminEmail } = require('../auth');
const { handle, cleanText, LIMITS, checkId } = require('../helpers');
const { authorOf } = require('../users');
const { syncCommentsCount } = require('../comments-count');

const router = express.Router();
router.param('id', checkId);

// Author emails stay private in public responses.
const withoutEmail = (post) => {
  if (!post) return post;
  const { email, ...rest } = post;
  return rest;
};

router.get('/allMsg', handle(async (req, res) => {
  const page = parseInt(req.query.page) || 1;
  const limit = Math.min(parseInt(req.query.limit) || 10, 100);
  const skip = (Math.max(page, 1) - 1) * limit;
  // Escaped so the search text is matched literally, not run as a pattern.
  const search = String(req.query.search || "").replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const sort = req.query.sort || "newest";

  let filter = {};
  if (search) {
    filter = {
      $or: [
        { title: { $regex: search, $options: "i" } },
        { text: { $regex: search, $options: "i" } },
        { tag: { $regex: search, $options: "i" } }
      ]
    };
  }

  let sortOptions = { postTime: -1 };
  if (sort === 'popular') {
    sortOptions = { upvote: -1 };
  }

  const allMessages = await allMsgCollection.find(filter)
    .sort(sortOptions)
    .skip(skip)
    .limit(limit)
    .toArray();

  const total = await allMsgCollection.countDocuments(filter);

  res.send({
    messages: allMessages.map(withoutEmail),
    totalPages: Math.ceil(total / limit),
    currentPage: page,
    totalMessages: total
  });
}));

// Every post by the signed-in user, not just the latest page
router.get('/allMsg/mine', verifyToken, handle(async (req, res) => {
  const posts = await allMsgCollection.find({ email: req.decoded.email }).sort({ postTime: -1 }).toArray();
  res.send(posts);
}));

router.get('/allMsg/:id', handle(async (req, res) => {
  const id = req.params.id;
  const message = await allMsgCollection.findOne({ _id: new ObjectId(id) });
  res.send(withoutEmail(message));
}));

// How many posts the signed-in user has
router.get('/allMsg/count/:email', verifyToken, handle(async (req, res) => {
  const email = req.params.email;
  if (email !== req.decoded.email) {
    return res.status(403).send({ message: 'forbidden access' });
  }
  const count = await allMsgCollection.countDocuments({ email });
  res.send({ count });
}));

router.post('/allMsg', verifyToken, handle(async (req, res) => {
  const fields = {};
  for (const field of ['title', 'text', 'tag']) {
    fields[field] = cleanText(req.body?.[field], LIMITS[field]);
    if (!fields[field]) {
      return res.status(400).send({ message: `${field} is required and can have up to ${LIMITS[field]} characters` });
    }
  }
  const email = req.decoded.email;
  const user = await userCollection.findOne({ email });

  // Calculate the start of the current month
  const now = new Date();
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();

  const messageCount = await allMsgCollection.countDocuments({
    email: email,
    postTime: { $gte: startOfMonth }
  });

  if (user?.membership !== 'member' && messageCount >= 5) {
    return res.status(403).send({ message: 'Free users can only publish 5 posts per month. Upgrade to post limitlessly!' });
  }

  const msg = {
    ...fields,
    ...authorOf(user),
    email,
    postTime: new Date().toISOString(),
    upvote: 0,
    downvote: 0,
    commentsCount: 0
  };
  const result = await allMsgCollection.insertOne(msg);
  req.app.get('io').emit('new-post', withoutEmail(msg));
  res.send(result);
}));

// The database allows one vote per user per post. Voting waits for this index, and a
// failed attempt is retried on the next vote, so votes are never saved without it.
let votesIndex = null;
const ensureVotesIndex = () => {
  votesIndex ??= votesCollection.createIndex({ postId: 1, email: 1 }, { unique: true })
    .catch((err) => { votesIndex = null; throw err; });
  return votesIndex;
};

const vote = (type, other) => handle(async (req, res) => {
  await ensureVotesIndex();
  const _id = new ObjectId(req.params.id);
  if (!(await allMsgCollection.findOne({ _id }))) {
    return res.status(404).send({ message: 'post not found' });
  }

  // Taken from the ObjectId, so one post always has one spelling.
  const key = { postId: _id.toString(), email: req.decoded.email };
  const moveVote = async () => {
    const { modifiedCount } = await votesCollection.updateOne({ ...key, type: other }, { $set: { type } });
    return modifiedCount === 1;
  };

  let moved = await moveVote();
  if (!moved) {
    try {
      await votesCollection.insertOne({ ...key, type });
    } catch (err) {
      if (err.code !== 11000) throw err;
      // A vote exists: either the same one, or the opposite one saved a moment ago.
      moved = await moveVote();
      if (!moved) {
        return res.status(409).send({ message: `You have already ${type}d this post`, modifiedCount: 0 });
      }
    }
  }

  let result;
  try {
    result = await allMsgCollection.updateOne({ _id }, { $inc: moved ? { [type]: 1, [other]: -1 } : { [type]: 1 } });
  } catch (err) {
    // The total did not change, so take the vote back and let the user try again.
    if (moved) await votesCollection.updateOne({ ...key, type }, { $set: { type: other } });
    else await votesCollection.deleteOne({ ...key, type });
    throw err;
  }
  req.app.get('io').emit('vote-update', { id: key.postId, type, moved });
  res.send({ ...result, moved });
});

router.patch('/allMsg/upvote/:id', verifyToken, vote('upvote', 'downvote'));
router.patch('/allMsg/downvote/:id', verifyToken, vote('downvote', 'upvote'));

router.patch('/allMsg/commentsCount/:id', verifyToken, handle(async (req, res) => {
  const id = req.params.id;
  const result = await syncCommentsCount(id);
  res.send(result);
}));

// Authors can delete their own posts, admins can delete any.
router.delete('/allMsg/:id', verifyToken, handle(async (req, res) => {
  const id = req.params.id;
  const post = await allMsgCollection.findOne({ _id: new ObjectId(id) });
  if (post?.email !== req.decoded.email && !(await isAdminEmail(req.decoded.email))) {
    return res.status(403).send({ message: 'forbidden access' });
  }
  const result = await allMsgCollection.deleteOne({ _id: new ObjectId(id) });
  await commentsCollection.deleteMany({ postId: id });
  await votesCollection.deleteMany({ postId: new ObjectId(id).toString() });
  res.send(result);
}));

module.exports = router;
