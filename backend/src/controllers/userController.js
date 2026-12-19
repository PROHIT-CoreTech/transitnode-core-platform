const User = require('../models/NoSQL/User');
const bcrypt = require('bcrypt');

// GET /api/users
exports.getAllUsers = async (req, res) => {
  try {
    const users = await User.find({ tenantId: req.user.tenantId }, '-password').sort({ createdAt: -1 });
    res.status(200).json({ users });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error fetching users' });
  }
};

// GET /api/users/:id
exports.getUserById = async (req, res) => {
  try {
    const { id } = req.params;
    const user = await User.findOne({ _id: id, tenantId: req.user.tenantId }, '-password');
    
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }
    
    res.status(200).json({ user });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error fetching user details' });
  }
};

const LEGACY_ROLE_MAP = {
  OPERATION: 'OPERATION_EXECUTIVE',
  OPERATOR: 'OPERATION_EXECUTIVE',
  RECEPTIONIST: 'OPERATION_EXECUTIVE'
};

// PUT /api/users/:id
exports.updateUser = async (req, res) => {
  try {
    const { id } = req.params;
    const { email, name, role, username, mobileNumber, password } = req.body;
    
    const user = await User.findOne({ _id: id, tenantId: req.user.tenantId });
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    if (email) user.email = email.trim();
    if (name) user.name = name.trim();
    if (role) {
      const normalizedRole = String(role).trim().toUpperCase();
      user.role = LEGACY_ROLE_MAP[normalizedRole] || normalizedRole;
    } else if (user.role && LEGACY_ROLE_MAP[user.role]) {
      user.role = LEGACY_ROLE_MAP[user.role];
    }
    if (username) user.username = username.trim();
    if (mobileNumber) user.mobileNumber = mobileNumber.trim();

    if (password && String(password).trim()) {
      const salt = await bcrypt.genSalt(10);
      user.password = await bcrypt.hash(password, salt);
    }

    await user.save();

    res.status(200).json({ 
      message: 'User updated successfully', 
      user: { id: user._id, email: user.email, name: user.name, role: user.role, username: user.username, mobileNumber: user.mobileNumber } 
    });
  } catch (error) {
    console.error('Error updating user:', error);
    if (error.code === 11000) {
      return res.status(400).json({ message: 'Email, username, or mobile number is already in use by another user.' });
    }
    if (error.name === 'ValidationError') {
      const details = Object.values(error.errors || {}).map((e) => e.message).join(' ');
      return res.status(400).json({ message: details || 'Invalid user data.' });
    }
    if (error.name === 'CastError') {
      return res.status(400).json({ message: 'Invalid user ID.' });
    }
    res.status(500).json({ message: 'Server error updating user' });
  }
};

// DELETE /api/users/:id
exports.deleteUser = async (req, res) => {
  try {
    const { id } = req.params;
    if (String(id) === String(req.user.userId)) {
      return res.status(400).json({ message: 'You cannot delete your own logged-in account.' });
    }
    const user = await User.findOneAndDelete({ _id: id, tenantId: req.user.tenantId });
    
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }
    
    res.status(200).json({ message: 'User deleted successfully' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error deleting user' });
  }
};

// POST /api/users/setup-admin
exports.setupAdmin = async (req, res) => {
  try {
    const { username, password, tenantId } = req.body;
    
    if (!username || !password) {
      return res.status(400).json({ message: 'Username and password are required' });
    }

    const Tenant = require('../models/NoSQL/Tenant');
    const jwt = require('jsonwebtoken');

    // 1. Try to authenticate via JWT (Scenario A: Online Checkout / Magic Link)
    let userId = null;
    const authHeader = req.header('Authorization');
    if (authHeader && authHeader.startsWith('Bearer ')) {
      try {
        const token = authHeader.split(' ')[1];
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        userId = decoded.userId;
      } catch (err) {
        // Token invalid, fall back to Scenario B
      }
    }

    // 2. Fallback to tenantId from body (Scenario B: Offline Manual Onboarding)
    const workspaceId = tenantId || req.header('x-workspace-id');

    if (userId) {
      // Scenario A: Existing User logic
      const user = await User.findById(userId);
      if (!user) return res.status(404).json({ message: 'Admin user not found' });
      if (user.role !== 'ADMIN') return res.status(403).json({ message: 'Only ADMIN can perform initial setup' });

      const tenant = user.tenantId ? await Tenant.findById(user.tenantId) : null;
      if (tenant && tenant.adminSetupComplete) {
        return res.status(403).json({ message: 'Admin setup is already complete. Please log in.' });
      }

      const existingUser = await User.findOne({ username, _id: { $ne: userId } });
      if (existingUser) return res.status(400).json({ message: 'Username is already taken' });

      const salt = await bcrypt.genSalt(10);
      user.password = await bcrypt.hash(password, salt);
      user.username = username;
      await user.save();

      await Tenant.findByIdAndUpdate(user.tenantId, { adminSetupComplete: true });
      return res.status(200).json({ message: 'Admin credentials configured successfully' });

    } else if (workspaceId && workspaceId !== 'MAIN') {
      // Scenario B: Initial setup only — refuse if already completed or unpaid
      const tenant = await Tenant.findById(workspaceId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });

      if (tenant.adminSetupComplete) {
        return res.status(403).json({ message: 'Admin setup is already complete. Please log in.' });
      }

      const isPaidOnlinePlan = !['TRIAL', 'LIFETIME'].includes(tenant.planType);
      const isLocalSim = process.env.NODE_ENV?.toLowerCase() === 'localhost' && !process.env.CASHFREE_CLIENT_ID;
      if (isPaidOnlinePlan && tenant.paymentStatus !== 'PAID' && !isLocalSim) {
        try {
          const { getCashfreeOrder } = require('../config/cashfree');
          const cfOrder = await getCashfreeOrder(`order_tenant_${tenant._id}`);
          if (!cfOrder || cfOrder.order_status !== 'PAID') {
            return res.status(402).json({ message: 'Subscription payment has not been completed.' });
          }
          tenant.paymentStatus = 'PAID';
        } catch (cfErr) {
          return res.status(402).json({ message: 'Unable to verify subscription payment. Please complete payment first.' });
        }
      }

      const salt = await bcrypt.genSalt(10);
      const hashedPassword = await bcrypt.hash(password, salt);

      let adminUser = await User.findOne({ tenantId: tenant._id, role: 'ADMIN' });
      const existingUser = await User.findOne({
        username,
        ...(adminUser ? { _id: { $ne: adminUser._id } } : {})
      });
      if (existingUser) return res.status(400).json({ message: 'Username is already taken' });

      if (adminUser) {
        adminUser.username = username;
        if (username.includes('@')) adminUser.email = username;
        adminUser.password = hashedPassword;
        await adminUser.save();
      } else {
        adminUser = new User({
          tenantId: tenant._id,
          username,
          email: username.includes('@') ? username : `admin@${tenant.customSubdomain}.prohitcoretech.in`,
          password: hashedPassword,
          name: 'Admin - ' + tenant.companyName,
          role: 'ADMIN'
        });
        await adminUser.save();
      }

      tenant.adminSetupComplete = true;
      if (!isPaidOnlinePlan || isLocalSim) {
        tenant.paymentStatus = 'PAID';
      }
      await tenant.save();

      return res.status(200).json({ 
        message: 'Admin credentials configured successfully',
        fullLoginUrl: tenant.fullLoginUrl 
      });

    } else {
      return res.status(401).json({ message: 'Access Denied. Invalid or expired authentication token.' });
    }

  } catch (error) {
    console.error('Error in setupAdmin:', error);
    res.status(500).json({ message: 'Server error during admin setup' });
  }
};
