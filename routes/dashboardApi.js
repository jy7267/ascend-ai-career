/**
 * GET /api/dashboard/data — latest dashboard bundle (same shape as server-rendered dashboard).
 */
const express = require("express");
const { getDashboardBundleForUser } = require("../lib/dashboardBundle");

const router = express.Router();

router.get("/data", async (req, res) => {
  try {
    const bundle = await getDashboardBundleForUser(req.session.user.id);
    return res.json(bundle);
  } catch (e) {
    console.error("GET /api/dashboard/data:", e);
    return res.status(500).json({ error: "Could not load dashboard data." });
  }
});

module.exports = router;
