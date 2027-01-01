const { createHash } = require('crypto');
const { ObjectId } = require('mongodb');
const { userCollection } = require('./db');
const { cleanText } = require('./helpers');

// Creates the user's record, or brings its name and photo up to date.
// Only call this with an email taken from a verified token.
const saveUser = async (email, { name, photo }) => {
  const profile = {};
  if (cleanText(name, 100)) profile.name = cleanText(name, 100);
  if (cleanText(photo, 2048)) profile.photo = cleanText(photo, 2048);

  if (!(await userCollection.findOne({ email }))) {
    // The ID is made from the email, so two requests at once cannot create two records.
    const _id = new ObjectId(createHash('sha256').update(email).digest('hex').slice(0, 24));
    try {
      return await userCollection.insertOne({ _id, email, ...profile });
    } catch (err) {
      if (err.code !== 11000) throw err;
    }
  }
  if (Object.keys(profile).length) {
    await userCollection.updateOne({ email }, { $set: profile });
  }
  return { message: 'user already exists', insertedId: null };
};

// The name and photo shown with a post or comment come from the account, never from the request.
const authorOf = (user) => ({ name: user?.name || 'DialogueDock user', photo: user?.photo || '' });

module.exports = { saveUser, authorOf };
