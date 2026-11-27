const express = require('express');
const router = express.Router();
const saasController = require('../controllers/saasController');

// @route   POST /api/saas/register-tenant
// @desc    Register a new tenant
// @access  Public
router.post('/register-tenant', saasController.registerTenant);

// @route   GET /api/saas/plans
// @desc    Get active subscription plans for landing page
// @access  Public
router.get('/plans', saasController.getPublicSubscriptionPlans);

// @route   POST /api/saas/validate-coupon
// @desc    Validate coupon code and return discount
// @access  Public
router.post('/validate-coupon', saasController.validateCoupon);

// @route   GET /api/saas/tenant-profile
// @desc    Get tenant profile by subdomain
// @access  Public
router.get('/tenant-profile', saasController.getTenantProfile);

// @route   GET /api/saas/testimonials
// @desc    Get active testimonials for landing page
// @access  Public
router.get('/testimonials', saasController.getPublicTestimonials);

// @route   GET /api/saas/overview-video
// @desc    Get active overview video setting for landing page
// @access  Public
router.get('/overview-video', saasController.getPublicOverviewVideo);


const authGuard = require('../middleware/authGuard');
const checkRole = require('../middleware/checkRole');
const { ensureLifetimeTier } = require('../middleware/tierGuard');

const multer = require('multer');
const path = require('path');
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, path.join(__dirname, '../../uploads'));
  },
  filename: function (req, file, cb) {
    cb(null, Date.now() + '-' + file.originalname.replace(/\s+/g, '_'));
  }
});
const upload = multer({ storage: storage });

// @route   POST /api/saas/checkout
// @desc    Process SaaS payment gateway checkout
// @access  Private
router.post('/checkout', authGuard, saasController.processCheckout);

// @route   PUT /api/saas/tenant-profile
// @desc    Update tenant profile details
// @access  Private (Admin)
router.put('/tenant-profile', authGuard, checkRole('ADMIN'), upload.single('logoFile'), saasController.updateTenantProfile);

// @route   PUT /api/saas/tenant-profile/invoice-format
// @desc    Update tenant custom invoice template
// @access  Private (Admin + Lifetime)
router.put('/tenant-profile/invoice-format', authGuard, checkRole('ADMIN'), ensureLifetimeTier, upload.single('invoiceTemplate'), saasController.updateInvoiceFormat);

// @route   POST /api/saas/cashfree-webhook
// @desc    Webhook receiver for Cashfree payment status updates
// @access  Public
router.post('/cashfree-webhook', saasController.cashfreeWebhook);

module.exports = router;
