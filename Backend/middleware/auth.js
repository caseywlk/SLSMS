const jwt = require('jsonwebtoken');
require('dotenv').config();

const normaliseRole = (role) => {
  const value = String(role || '').toLowerCase();
  if (value === 'admin' || value === 'superadmin') return 'admin';
  if (value === 'staff' || value === 'librarian') return 'librarian';
  return 'student';
};

// Verify JWT token
const verifyToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1]; // Bearer TOKEN

  if (!token) {
    return res.status(401).json({ error: 'Access denied. No token provided.' });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.user = { ...decoded, role: normaliseRole(decoded.role) };
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token.' });
  }
};

// Role-based access control
const requireRole = (...roles) => {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Access denied. Insufficient permissions.' });
    }
    next();
  };
};

module.exports = { verifyToken, requireRole, normaliseRole };
