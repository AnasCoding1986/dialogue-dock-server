const express = require('express');
const { notificationCollection } = require('../db');
const { verifyToken, verifyAdmin } = require('../auth');

const router = express.Router();

router.get('/notification', async (req, res) => {
  const notifications = await notificationCollection.find().toArray();
  res.send(notifications);
});

router.post('/notification', verifyToken, verifyAdmin, async (req, res) => {
  const notification = req.body;
  const result = await notificationCollection.insertOne(notification);
  req.app.get('io').emit('new-notification', notification);
  res.send(result);
});

module.exports = router;
