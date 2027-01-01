// First, so the files loaded below can read their settings from .env.
require('dotenv').config();
const express = require('express');
const app = express();
const http = require('http');
const server = http.createServer(app);
const { Server } = require("socket.io");
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});
const cors = require('cors');
const { initializeApp } = require('firebase-admin/app');
const { client, connect } = require('./db');
const port = process.env.PORT || 5000;

// Verifying ID tokens only needs the (public) project ID, not a service account.
initializeApp({ projectId: process.env.FIREBASE_PROJECT_ID || 'dialoguedock-f470b' });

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

// The routes announce new posts, votes and comments through this.
app.set('io', io);

app.use(require('./routes/users'));
app.use(require('./routes/posts'));
app.use(require('./routes/comments'));
app.use(require('./routes/notifications'));
app.use(require('./routes/payments'));

app.get('/', (req, res) => {
  res.send('DialogueDock is running');
});

// Global Error Handler
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).send('Something broke!');
});

async function run() {
  await connect();

  // Send a ping to confirm a successful connection
  await client.db("admin").command({ ping: 1 });
  console.log("Pinged your deployment. You successfully connected to MongoDB!");

  server.listen(port, () => {
    console.log(`DialogueDock is sitting on port ${port}`);
  });
}
run();
