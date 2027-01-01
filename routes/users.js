const express = require('express');
const jwt = require('jsonwebtoken');
const { ObjectId } = require('mongodb');
const { userCollection, allMsgCollection, commentsCollection } = require('../db');
const { verifyIdToken, verifyToken, isAdminEmail, verifyAdmin, verifySuperAdmin } = require('../auth');
const { handle, checkId } = require('../helpers');
const { saveUser } = require('../users');

const router = express.Router();
router.param('id', checkId);

// Issues an API token only to someone who proves their identity with a Firebase ID token.
router.post('/jwt', handle(async (req, res) => {
  const claims = await verifyIdToken(req.body?.idToken);
  if (!claims) {
    return res.status(401).send({ message: 'unauthorized access' });
  }
  const { email } = claims;
  // Older versions of the site call POST /users without a token, so their users are saved here.
  try {
    await saveUser(email, { name: claims.name, photo: claims.picture });
  } catch (err) {
    console.error('Could not save the user record:', err.message);
  }
  const token = jwt.sign({ email }, process.env.ACCESS_TOKEN_SECRET, { expiresIn: '1h' });
  res.send({ token });
}));

// Admins see everyone, other users see only their own record.
router.get('/users', verifyToken, handle(async (req, res) => {
  const query = (await isAdminEmail(req.decoded.email)) ? {} : { email: req.decoded.email };
  const users = await userCollection.find(query).toArray();
  res.send(users);
}));

router.get('/users/admin/:email', verifyToken, handle(async (req, res) => {
  const email = req.params.email;
  if (email !== req.decoded.email) {
    return res.status(403).send({ message: 'forbidden access' });
  }
  const user = await userCollection.findOne({ email });
  const role = user?.role || 'user';
  res.send({
    admin: role === 'admin' || role === 'superadmin',
    role: role
  });
}));

// Get user role
router.get('/users/role/:email', verifyToken, handle(async (req, res) => {
  const email = req.params.email;
  if (email !== req.decoded.email) {
    return res.status(403).send({ message: 'forbidden access' });
  }
  const user = await userCollection.findOne({ email });
  const role = user?.role || 'user';
  res.send({
    role: role,
    isAdmin: role === 'admin' || role === 'superadmin',
    isSuperAdmin: role === 'superadmin',
    membership: user?.membership || 'free'
  });
}));

// The email comes from the Firebase ID token, so people can only save their own record.
router.post('/users', handle(async (req, res) => {
  const claims = await verifyIdToken(req.body?.idToken);
  if (!claims) {
    return res.status(401).send({ message: 'unauthorized access' });
  }
  // Right after sign-up the token does not have the name yet, so the request can send it.
  // Role and membership are never read from the request.
  const { name, photo } = req.body;
  res.send(await saveUser(claims.email, { name: name || claims.name, photo: photo || claims.picture }));
}));

// Promote user to admin (admin or superadmin can do this)
router.patch('/users/admin/:id', verifyToken, verifyAdmin, handle(async (req, res) => {
  const id = req.params.id;
  const targetUser = await userCollection.findOne({ _id: new ObjectId(id) });
  // Prevent promoting a superadmin (their role shouldn't be changed by admin)
  if (targetUser?.role === 'superadmin') {
    return res.status(403).send({ message: 'Cannot modify super admin role' });
  }
  const result = await userCollection.updateOne({ _id: new ObjectId(id) }, { $set: { role: 'admin' } });
  res.send(result);
}));

// Remove admin role (super admin only)
router.patch('/users/remove-admin/:id', verifyToken, verifySuperAdmin, handle(async (req, res) => {
  const id = req.params.id;
  const targetUser = await userCollection.findOne({ _id: new ObjectId(id) });
  if (targetUser?.role === 'superadmin') {
    return res.status(403).send({ message: 'Cannot demote a super admin' });
  }
  const result = await userCollection.updateOne({ _id: new ObjectId(id) }, { $unset: { role: '' } });
  res.send(result);
}));

// Platform statistics (admin+ access)
router.get('/stats', verifyToken, verifyAdmin, handle(async (req, res) => {
  const totalUsers = await userCollection.countDocuments();
  const totalPosts = await allMsgCollection.countDocuments();
  const totalComments = await commentsCollection.countDocuments();
  const totalAdmins = await userCollection.countDocuments({ role: 'admin' });
  const totalMembers = await userCollection.countDocuments({ membership: 'member' });
  res.send({ totalUsers, totalPosts, totalComments, totalAdmins, totalMembers });
}));

module.exports = router;
