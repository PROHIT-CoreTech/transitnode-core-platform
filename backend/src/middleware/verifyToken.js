const jwt = require('jsonwebtoken');
const tenantContext = require('../utils/tenantContext');

module.exports = (req, res, next) => {
  const token = req.header('Authorization')?.split(' ')[1] || req.query.token;
  
  if (!token) {
    return res.status(401).json({ message: 'No token provided, authorization denied' });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.user = decoded; // Contains userId, role, tenantId
    
    // Parse Workspace ID from Headers
    const workspaceId = req.header('x-workspace-id');
    req.workspaceId = (!workspaceId || workspaceId === 'MAIN') ? null : workspaceId;

    if (req.user.tenantId) {
      return tenantContext.run(req.user.tenantId, () => next());
    }

    next();
  } catch (error) {
    res.status(401).json({ message: 'Token is not valid' });
  }
};
