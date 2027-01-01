const { ObjectId } = require('mongodb');
const { allMsgCollection, commentsCollection } = require('./db');

// The stored count is always recalculated, so it cannot drift when comments are deleted.
const syncCommentsCount = async (postId) => {
  if (!ObjectId.isValid(postId)) return null;
  const commentsCount = await commentsCollection.countDocuments({ postId: String(postId) });
  return allMsgCollection.updateOne({ _id: new ObjectId(postId) }, { $set: { commentsCount } });
};

module.exports = { syncCommentsCount };
