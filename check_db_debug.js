const { MongoClient } = require('mongodb');
require('dotenv').config();

async function checkDB() {
  const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.n6rvadf.mongodb.net/?appName=Cluster0`;
  const client = new MongoClient(uri);

  try {
    await client.connect();
    const db = client.db("DialogueDock");
    const collections = await db.listCollections().toArray();
    console.log("Collections:", collections.map(c => c.name));

    for (const collection of collections) {
      const count = await db.collection(collection.name).countDocuments();
      console.log(`Collection: ${collection.name}, Count: ${count}`);
    }

    const posts = await db.collection("allMsg").find().limit(5).toArray();
    console.log("Sample Posts:", JSON.stringify(posts, null, 2));

  } catch (err) {
    console.error("Error checking DB:", err);
  } finally {
    await client.close();
  }
}

checkDB();
