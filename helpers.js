const { ObjectId } = require('mongodb');

// Express 4 does not catch errors from async handlers, so pass them to the error handler.
const handle = (fn) => (req, res, next) => fn(req, res, next).catch(next);

// Returns the trimmed text, or null when it is not text, is empty or is too long.
const cleanText = (value, max) => {
  const text = typeof value === 'string' ? value.trim() : '';
  return text && text.length <= max ? text : null;
};

// Longest text accepted, in characters.
const LIMITS = { title: 200, text: 10000, tag: 50, comment: 5000 };

// Finds a document by an ID from the request body, which can be anything.
const findById = async (collection, id) => (
  typeof id === 'string' && ObjectId.isValid(id) ? collection.findOne({ _id: new ObjectId(id) }) : null
);

// A malformed ID would otherwise throw inside a handler and leave the request hanging.
// Each router with an :id in its paths uses this.
const checkId = (req, res, next, id) => {
  if (!ObjectId.isValid(id)) {
    return res.status(400).send({ message: 'invalid id' });
  }
  next();
};

module.exports = { handle, cleanText, LIMITS, findById, checkId };
