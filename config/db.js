/**
 * Database connection helper.
 * Reads MONGODB_URI from the environment and opens a single Mongoose connection.
 */
const mongoose = require("mongoose");

/**
 * Connects to MongoDB using the URI from process.env.
 * Call once when the app boots (see server.js).
 */
async function connectDB() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error("MONGODB_URI is not set. Copy .env.example to .env and fill in values.");
  }

  // Fail fast if MongoDB is not reachable (avoids a long hang on typos / stopped server).
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  console.log("Connected to MongoDB");
}

module.exports = connectDB;
