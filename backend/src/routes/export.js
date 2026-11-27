const express = require('express');
const router = express.Router();
const exportController = require('../controllers/exportController');
const verifyToken = require('../middleware/verifyToken');
const checkRole = require('../middleware/checkRole');

router.use(verifyToken);
router.use(checkRole(['ACCOUNTANT', 'ADMIN']));

router.get('/', exportController.exportFinancialData);

module.exports = router;
