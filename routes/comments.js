const express = require('express');
const { ObjectId } = require('mongodb');
const { userCollection, allMsgCollection, commentsCollection } = require('../db');
const { verifyToken, callerEmail, isAdminEmail } = require('../auth');
const { handle, cleanText, LIMITS, findById, checkId } = require('../helpers');
const { authorOf } = require('../users');
const { syncCommentsCount } = require('../comments-count');

const router = express.Router();
router.param('id', checkId);

router.get('/comments', handle(async (req, res) => {
  let query = {};
  if (req.query.postId) {
    query.postId = req.query.postId;
  }
  const allComments = await commentsCollection.find(query).toArray();
  const me = callerEmail(req);
  res.send(allComments.map(({ userEmail, ...comment }) => ({ ...comment, isMine: !!me && userEmail === me })));
}));

router.post('/comments', verifyToken, handle(async (req, res) => {
  const text = cleanText(req.body?.text, LIMITS.comment);
  if (!text) {
    return res.status(400).send({ message: `text is required and can have up to ${LIMITS.comment} characters` });
  }
  const post = await findById(allMsgCollection, req.body.postId);
  if (!post) {
    return res.status(400).send({ message: 'post not found' });
  }
  const postId = String(post._id);
  let parentId = null;
  if (req.body.parentId) {
    const parent = await findById(commentsCollection, req.body.parentId);
    if (parent?.postId !== postId) {
      return res.status(400).send({ message: 'parent comment not found on this post' });
    }
    parentId = String(parent._id);
  }

  const author = authorOf(await userCollection.findOne({ email: req.decoded.email }));
  const comment = {
    text,
    userName: author.name,
    userPhoto: author.photo,
    userEmail: req.decoded.email,
    postTitle: post.title,
    postId,
    parentId,
    time: new Date().toISOString()
  };
  const result = await commentsCollection.insertOne(comment);
  await syncCommentsCount(comment.postId);
  const { userEmail, ...publicComment } = comment;
  req.app.get('io').emit('new-comment', publicComment);
  res.send(result);
}));

// Authors can delete their own comments, admins can delete any.
router.delete('/comments/:id', verifyToken, handle(async (req, res) => {
  const id = req.params.id;
  const comment = await commentsCollection.findOne({ _id: new ObjectId(id) });
  if (comment?.userEmail !== req.decoded.email && !(await isAdminEmail(req.decoded.email))) {
    return res.status(403).send({ message: 'forbidden access' });
  }
  const result = await commentsCollection.deleteOne({ _id: new ObjectId(id) });
  if (comment) {
    // Replies are only shown under their parent, so they go with it.
    await commentsCollection.deleteMany({ parentId: id });
    await syncCommentsCount(comment.postId);
  }
  res.send(result);
}));

module.exports = router;
