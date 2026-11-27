const express = require('express');
const router = express.Router();
const telemetryController = require('../controllers/telemetryController');

/** Verify hardware webhook API key (fails closed if unconfigured or mismatched). */
const verifyTelemetryKey = (req, res, next) => {
  const configuredKey = process.env.TELEMETRY_API_KEY;
  const providedKey = req.headers['x-telemetry-api-key'];
  if (!configuredKey || !providedKey || providedKey !== configuredKey) {
    return res.status(401).json({ success: false, message: 'Unauthorized telemetry source' });
  }
  next();
};

// @route   POST /api/telemetry/location
// @desc    Webhook receiver for real-time vehicle GPS coordinates and Geofence monitoring
// @access  Hardware API Key
router.post('/location', verifyTelemetryKey, telemetryController.processTelemetry);

module.exports = router;
