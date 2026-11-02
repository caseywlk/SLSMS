const jwt = require('jsonwebtoken');
require('dotenv').config();
const db = require('../config/db');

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

  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token.' });
  }
  // Check the account on every request so deactivation and role changes apply straight away.
  db.query('SELECT role, is_active FROM users WHERE user_id = ?', [decoded.userId])
    .then(([[account]]) => {
      if (!account || !Number(account.is_active)) return res.status(401).json({ error: 'This account is no longer active. Please contact the library.' });
      req.user = { ...decoded, role: normaliseRole(account.role) };
      next();
    })
    .catch(next);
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
