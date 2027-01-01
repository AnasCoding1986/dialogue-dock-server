const { MongoClient, ServerApiVersion } = require('mongodb');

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

const db = client.db("DialogueDock");
const userCollection = db.collection("users");
const allMsgCollection = db.collection("allMsg");
const notificationCollection = db.collection("notification");
const commentsCollection = db.collection("comments");
const votesCollection = db.collection("votes");

// Tries 8 times, 5 seconds apart, before giving up.
const connect = async () => {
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
};

module.exports = {
  client,
  connect,
  userCollection,
  allMsgCollection,
  notificationCollection,
  commentsCollection,
  votesCollection,
};
