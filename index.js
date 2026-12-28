const express = require('express');
const app = express();
const http = require('http');
const { createHash } = require('crypto');
const server = http.createServer(app);
const { Server } = require("socket.io");
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});
const cors = require('cors');
const jwt = require('jsonwebtoken');
require('dotenv').config();
const stripe = require("stripe")(process.env.STRIPE_SECRET_KEY);
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const port = process.env.PORT || 5000;

// Verifying ID tokens only needs the (public) project ID, not a service account.
initializeApp({ projectId: process.env.FIREBASE_PROJECT_ID || 'dialoguedock-f470b' });

// Set on the server so the browser cannot choose what a membership costs.
const MEMBERSHIP_PRICE_CENTS = 10000;
const dns = require('dns');
// Use Google Public DNS to bypass potential local DNS issues
try {
  dns.setServers(['8.8.8.8', '8.8.4.4']);
  console.log("Using Google Public DNS for resolution");
} catch (e) {
  console.error("Failed to set custom DNS servers", e);
}

// Global error handlers to prevent crashes
process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled Rejection at:', promise, 'reason:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception thrown:', err);
});

// Middleware
app.use(cors({
  origin: ['http://localhost:5173', 'http://localhost:5174', 'http://localhost:3000', 'https://dialoguedock.vercel.app'],
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']
}));
app.use(express.json());

const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');
const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.n6rvadf.mongodb.net/?appName=Cluster0`;

// Create a MongoClient with a MongoClientOptions object to set the Stable API version
const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
  family: 4, // Force IPv4
});

async function run() {
  let retries = 8;
  let connected = false;
  while (retries > 0) {
    try {
      // Connect the client to the server
      await client.connect();
      console.log("Connected to MongoDB");
      connected = true;
      break; // connection successful
    } catch (err) {
      console.error(`Connection attempt failed. Retries left: ${retries - 1}`, err.message);
      retries -= 1;
      if (retries === 0) {
        console.error("All connection attempts failed. Server will continue running but DB operations will fail.");
        break;
      }
      // Wait 5 seconds before retrying
      await new Promise(res => setTimeout(res, 5000));
    }
  }

  if (!connected) {
    console.error("Server starting without DB connection...");
  }

  const userCollection = client.db("DialogueDock").collection("users");
  const allMsgCollection = client.db("DialogueDock").collection("allMsg");
  const notificationCollection = client.db("DialogueDock").collection("notification");
  const commentsCollection = client.db("DialogueDock").collection("comments");
  const votesCollection = client.db("DialogueDock").collection("votes");

  // Express 4 does not catch errors from async handlers, so pass them to the error handler.
  const handle = (fn) => (req, res, next) => fn(req, res, next).catch(next);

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

  // Returns the trimmed text, or null when it is not text, is empty or is too long.
  const cleanText = (value, max) => {
    const text = typeof value === 'string' ? value.trim() : '';
    return text && text.length <= max ? text : null;
  };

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

  // JWT related
  // Issues an API token only to someone who proves their identity with a Firebase ID token.
  app.post('/jwt', async (req, res) => {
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
  });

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

  // A malformed ID would otherwise throw inside a handler and leave the request hanging.
  app.param('id', (req, res, next, id) => {
    if (!ObjectId.isValid(id)) {
      return res.status(400).send({ message: 'invalid id' });
    }
    next();
  });

  // Middleware to verify admin (allows both admin and superadmin)
  const verifyAdmin = async (req, res, next) => {
    const email = req.decoded.email;
    const user = await userCollection.findOne({ email });
    if (user?.role !== 'admin' && user?.role !== 'superadmin') {
      return res.status(403).send({ message: 'forbidden access' });
    }
    next();
  };

  // Middleware to verify super admin only
  const verifySuperAdmin = async (req, res, next) => {
    const email = req.decoded.email;
    const user = await userCollection.findOne({ email });
    if (user?.role !== 'superadmin') {
      return res.status(403).send({ message: 'forbidden access - super admin only' });
    }
    next();
  };

  // Users routes
  const isAdminEmail = async (email) => {
    const user = await userCollection.findOne({ email });
    return user?.role === 'admin' || user?.role === 'superadmin';
  };

  // Admins see everyone, other users see only their own record.
  app.get('/users', verifyToken, async (req, res) => {
    const query = (await isAdminEmail(req.decoded.email)) ? {} : { email: req.decoded.email };
    const users = await userCollection.find(query).toArray();
    res.send(users);
  });

  app.get('/users/admin/:email', verifyToken, async (req, res) => {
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
  });

  // Get user role
  app.get('/users/role/:email', verifyToken, async (req, res) => {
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
  });

  // The email comes from the Firebase ID token, so people can only save their own record.
  app.post('/users', handle(async (req, res) => {
    const claims = await verifyIdToken(req.body?.idToken);
    if (!claims) {
      return res.status(401).send({ message: 'unauthorized access' });
    }
    // Right after sign-up the token does not have the name yet, so the request can send it.
    // Role and membership are never read from the request.
    const { name, photo } = req.body;
    res.send(await saveUser(claims.email, { name: name || claims.name, photo: photo || claims.picture }));
  }));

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

  app.patch('/users/:email', verifyToken, handle(async (req, res) => {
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

  // Promote user to admin (admin or superadmin can do this)
  app.patch('/users/admin/:id', verifyToken, verifyAdmin, async (req, res) => {
    const id = req.params.id;
    const targetUser = await userCollection.findOne({ _id: new ObjectId(id) });
    // Prevent promoting a superadmin (their role shouldn't be changed by admin)
    if (targetUser?.role === 'superadmin') {
      return res.status(403).send({ message: 'Cannot modify super admin role' });
    }
    const result = await userCollection.updateOne({ _id: new ObjectId(id) }, { $set: { role: 'admin' } });
    res.send(result);
  });

  // Remove admin role (super admin only)
  app.patch('/users/remove-admin/:id', verifyToken, verifySuperAdmin, async (req, res) => {
    const id = req.params.id;
    const targetUser = await userCollection.findOne({ _id: new ObjectId(id) });
    if (targetUser?.role === 'superadmin') {
      return res.status(403).send({ message: 'Cannot demote a super admin' });
    }
    const result = await userCollection.updateOne({ _id: new ObjectId(id) }, { $unset: { role: '' } });
    res.send(result);
  });

  // Platform statistics (admin+ access)
  app.get('/stats', verifyToken, verifyAdmin, async (req, res) => {
    const totalUsers = await userCollection.countDocuments();
    const totalPosts = await allMsgCollection.countDocuments();
    const totalComments = await commentsCollection.countDocuments();
    const totalAdmins = await userCollection.countDocuments({ role: 'admin' });
    const totalMembers = await userCollection.countDocuments({ membership: 'member' });
    res.send({ totalUsers, totalPosts, totalComments, totalAdmins, totalMembers });
  });

  // The stored count is always recalculated, so it cannot drift when comments are deleted.
  const syncCommentsCount = async (postId) => {
    if (!ObjectId.isValid(postId)) return null;
    const commentsCount = await commentsCollection.countDocuments({ postId: String(postId) });
    return allMsgCollection.updateOne({ _id: new ObjectId(postId) }, { $set: { commentsCount } });
  };

  // Author emails stay private in public responses.
  const withoutEmail = (post) => {
    if (!post) return post;
    const { email, ...rest } = post;
    return rest;
  };

  // Longest text accepted, in characters.
  const LIMITS = { title: 200, text: 10000, tag: 50, comment: 5000 };

  // The name and photo shown with a post or comment come from the account, never from the request.
  const authorOf = (user) => ({ name: user?.name || 'DialogueDock user', photo: user?.photo || '' });

  // Finds a document by an ID from the request body, which can be anything.
  const findById = async (collection, id) => (
    typeof id === 'string' && ObjectId.isValid(id) ? collection.findOne({ _id: new ObjectId(id) }) : null
  );

  // allMsg routes
  app.get('/allMsg', async (req, res) => {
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
  });

  // Every post by the signed-in user, not just the latest page
  app.get('/allMsg/mine', verifyToken, async (req, res) => {
    const posts = await allMsgCollection.find({ email: req.decoded.email }).sort({ postTime: -1 }).toArray();
    res.send(posts);
  });

  app.get('/allMsg/:id', async (req, res) => {
    const id = req.params.id;
    const message = await allMsgCollection.findOne({ _id: new ObjectId(id) });
    res.send(withoutEmail(message));
  });

  // Add this new route for message count by email
  app.get('/allMsg/count/:email', verifyToken, async (req, res) => {
    const email = req.params.email;
    if (email !== req.decoded.email) {
      return res.status(403).send({ message: 'forbidden access' });
    }
    const count = await allMsgCollection.countDocuments({ email });
    res.send({ count });
  });

  app.post('/allMsg', verifyToken, handle(async (req, res) => {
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
    io.emit('new-post', withoutEmail(msg));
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
    io.emit('vote-update', { id: key.postId, type, moved });
    res.send({ ...result, moved });
  });

  app.patch('/allMsg/upvote/:id', verifyToken, vote('upvote', 'downvote'));
  app.patch('/allMsg/downvote/:id', verifyToken, vote('downvote', 'upvote'));

  app.patch('/allMsg/commentsCount/:id', verifyToken, async (req, res) => {
    const id = req.params.id;
    const result = await syncCommentsCount(id);
    res.send(result);
  });

  // Authors can delete their own posts, admins can delete any.
  app.delete('/allMsg/:id', verifyToken, async (req, res) => {
    const id = req.params.id;
    const post = await allMsgCollection.findOne({ _id: new ObjectId(id) });
    if (post?.email !== req.decoded.email && !(await isAdminEmail(req.decoded.email))) {
      return res.status(403).send({ message: 'forbidden access' });
    }
    const result = await allMsgCollection.deleteOne({ _id: new ObjectId(id) });
    await commentsCollection.deleteMany({ postId: id });
    await votesCollection.deleteMany({ postId: new ObjectId(id).toString() });
    res.send(result);
  });

  // Comments routes

  app.get('/comments', async (req, res) => {
    let query = {};
    if (req.query.postId) {
      query.postId = req.query.postId;
    }
    const allComments = await commentsCollection.find(query).toArray();
    const me = callerEmail(req);
    res.send(allComments.map(({ userEmail, ...comment }) => ({ ...comment, isMine: !!me && userEmail === me })));
  });

  app.post('/comments', verifyToken, handle(async (req, res) => {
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
    io.emit('new-comment', publicComment);
    res.send(result);
  }));

  // Authors can delete their own comments, admins can delete any.
  app.delete('/comments/:id', verifyToken, async (req, res) => {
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
  });

  // Notification routes
  app.get('/notification', async (req, res) => {
    const notifications = await notificationCollection.find().toArray();
    res.send(notifications);
  });

  app.post('/notification', verifyToken, verifyAdmin, async (req, res) => {
    const notification = req.body;
    const result = await notificationCollection.insertOne(notification);
    io.emit('new-notification', notification);
    res.send(result);
  });

  // Payment intent route
  // Each user has one open payment at a time. It is remembered on their record, so someone
  // who paid but did not get the membership receives it here instead of paying again.
  app.post("/create-payment-intent", verifyToken, handle(async (req, res) => {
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

  // Send a ping to confirm a successful connection
  await client.db("admin").command({ ping: 1 });
  console.log("Pinged your deployment. You successfully connected to MongoDB!");

  app.get('/', (req, res) => {
    res.send('DialogueDock is running');
  });

  // Global Error Handler
  app.use((err, req, res, next) => {
    console.error(err.stack);
    res.status(500).send('Something broke!');
  });

  server.listen(port, () => {
    console.log(`DialogueDock is sitting on port ${port}`);
  });
}
run();
