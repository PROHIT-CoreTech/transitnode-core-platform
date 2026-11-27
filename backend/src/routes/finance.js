const express = require('express');
const router = express.Router();
const financeController = require('../controllers/financeController');
const verifyToken = require('../middleware/verifyToken');
const checkRole = require('../middleware/checkRole');

// Apply auth and role middleware
router.use(verifyToken);
router.use(checkRole(['ACCOUNTANT', 'ADMIN']));

router.get('/ledger', financeController.getTrialBalance);
router.get('/pnl', financeController.getPnL);
router.get('/trips/:trackingNumber', financeController.getTripDetails);

module.exports = router;
