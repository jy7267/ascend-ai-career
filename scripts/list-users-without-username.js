/**
 * Lists accounts that have no username (legacy signups).
 * Run: node scripts/list-users-without-username.js
 * Requires MONGODB_URI in .env (same as the app).
 */
require("dotenv").config();
const mongoose = require("mongoose");
const User = require("../models/User");

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error("Set MONGODB_URI in .env");
    process.exit(1);
  }
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 8000 });
  const q = {
    $or: [{ username: { $exists: false } }, { username: null }, { username: "" }],
  };
  const count = await User.countDocuments(q);
  console.log("Users without username:", count);
  const rows = await User.find(q).select("email createdAt").sort({ createdAt: -1 }).limit(50).lean();
  rows.forEach((u) => {
    console.log(" -", u.email, u.createdAt ? "(" + new Date(u.createdAt).toISOString().slice(0, 10) + ")" : "");
  });
  if (count > 50) console.log("…showing first 50 only");
  await mongoose.disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
