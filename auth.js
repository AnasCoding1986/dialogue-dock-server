const jwt = require('jsonwebtoken');
const { getAuth } = require('firebase-admin/auth');
const { userCollection } = require('./db');
const { handle } = require('./helpers');

// Returns the verified claims of a Firebase ID token, or null when it proves no email.
const verifyIdToken = async (idToken) => {
  if (typeof idToken !== 'string' || !idToken) return null;
  try {
    const claims = await getAuth().verifyIdToken(idToken);
    return claims.email ? claims : null;
  } catch (err) {
    return null;
  }
};

// Middleware to verify token
const verifyToken = (req, res, next) => {
  if (!req.headers.authorization) {
    return res.status(401).send({ message: 'unauthorized access' });
  }
  const token = req.headers.authorization.split(' ')[1];
  jwt.verify(token, process.env.ACCESS_TOKEN_SECRET, (err, decoded) => {
    if (err) {
      return res.status(401).send({ message: 'unauthorized access' });
    }
    req.decoded = decoded;
    next();
  });
};

// Reads the caller's email when a valid token is sent, without requiring one.
const callerEmail = (req) => {
  try {
    return jwt.verify(req.headers.authorization.split(' ')[1], process.env.ACCESS_TOKEN_SECRET).email;
  } catch (err) {
    return null;
  }
};

const isAdminEmail = async (email) => {
  const user = await userCollection.findOne({ email });
  return user?.role === 'admin' || user?.role === 'superadmin';
};

// Middleware to verify admin (allows both admin and superadmin)
const verifyAdmin = handle(async (req, res, next) => {
  const email = req.decoded.email;
  const user = await userCollection.findOne({ email });
  if (user?.role !== 'admin' && user?.role !== 'superadmin') {
    return res.status(403).send({ message: 'forbidden access' });
  }
  next();
});

// Middleware to verify super admin only
const verifySuperAdmin = handle(async (req, res, next) => {
  const email = req.decoded.email;
  const user = await userCollection.findOne({ email });
  if (user?.role !== 'superadmin') {
    return res.status(403).send({ message: 'forbidden access - super admin only' });
  }
  next();
});

module.exports = { verifyIdToken, verifyToken, callerEmail, isAdminEmail, verifyAdmin, verifySuperAdmin };
