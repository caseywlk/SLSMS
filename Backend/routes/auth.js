const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('../config/db');
const { verifyToken } = require('../middleware/auth');
const { portalRole } = require('../services/library');
const router = express.Router();

const tokenFor = (user) => jwt.sign({ userId: user.user_id, role: portalRole(user.role), email: user.email }, process.env.JWT_SECRET, { expiresIn: '8h' });
const userData = (user) => ({ id: user.user_id, studentId: user.student_id, fullName: user.full_name, email: user.email, role: portalRole(user.role) });

router.post('/register', async (req, res, next) => {
  try {
    const { fullName, email, password, studentId } = req.body;
    if (!fullName || !email || !password || password.length < 8) return res.status(400).json({ error: 'Full name, email, and a password of at least 8 characters are required.' });
    const [existing] = await db.query('SELECT user_id FROM users WHERE email = ? OR (? IS NOT NULL AND student_id = ?)', [email.trim(), studentId || null, studentId || null]);
    if (existing.length) return res.status(409).json({ error: 'An account with those details already exists.' });
    const [result] = await db.query('INSERT INTO users (student_id, full_name, email, password_hash, role, is_active, created_at) VALUES (?, ?, ?, ?, ?, 1, NOW())', [studentId || null, fullName.trim(), email.trim().toLowerCase(), await bcrypt.hash(password, 12), 'Student']);
    const [rows] = await db.query('SELECT * FROM users WHERE user_id = ?', [result.insertId]);
    res.status(201).json({ token: tokenFor(rows[0]), user: userData(rows[0]) });
  } catch (error) { next(error); }
});

router.post('/login', async (req, res, next) => {
  try {
    const identifier = String(req.body.identifier || req.body.email || '').trim();
    const { password } = req.body;
    const [rows] = await db.query('SELECT * FROM users WHERE (email = ? OR student_id = ?) AND is_active = 1', [identifier.toLowerCase(), identifier]);
    if (!rows.length || !password || !(await bcrypt.compare(password, rows[0].password_hash))) return res.status(401).json({ error: 'Incorrect email or password.' });
    res.json({ token: tokenFor(rows[0]), user: userData(rows[0]) });
  } catch (error) { next(error); }
});

router.get('/me', verifyToken, async (req, res, next) => { try { const [rows] = await db.query('SELECT * FROM users WHERE user_id = ?', [req.user.userId]); if (!rows.length) return res.status(404).json({ error: 'User not found.' }); res.json({ user: userData(rows[0]) }); } catch (error) { next(error); } });

router.put('/profile', verifyToken, async (req, res, next) => {
  try {
    const fullName = String(req.body.fullName || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    if (!fullName || !email) return res.status(400).json({ error: 'Full name and email are required.' });
    if (password && password.length < 8) return res.status(400).json({ error: 'A new password must contain at least 8 characters.' });
    const [existing] = await db.query('SELECT user_id FROM users WHERE email = ? AND user_id != ?', [email, req.user.userId]);
    if (existing.length) return res.status(409).json({ error: 'That email address is already in use.' });
    if (password) await db.query('UPDATE users SET full_name = ?, email = ?, password_hash = ? WHERE user_id = ?', [fullName, email, await bcrypt.hash(password, 12), req.user.userId]);
    else await db.query('UPDATE users SET full_name = ?, email = ? WHERE user_id = ?', [fullName, email, req.user.userId]);
    const [rows] = await db.query('SELECT * FROM users WHERE user_id = ?', [req.user.userId]);
    res.json({ user: userData(rows[0]), token: tokenFor(rows[0]) });
  } catch (error) { next(error); }
});

router.get('/preferences', verifyToken, async (req, res, next) => {
  try {
    const [rows] = await db.query('SELECT pomodoro_enabled AS pomodoroEnabled, focus_minutes AS focusMinutes, break_minutes AS breakMinutes FROM user_preferences WHERE user_id = ?', [req.user.userId]);
    res.json({ preferences: rows[0] || { pomodoroEnabled: false, focusMinutes: 25, breakMinutes: 5 } });
  } catch (error) { next(error); }
});

router.put('/preferences', verifyToken, async (req, res, next) => {
  try {
    const pomodoroEnabled = Boolean(req.body.pomodoroEnabled);
    const focusMinutes = Math.min(90, Math.max(5, Number.parseInt(req.body.focusMinutes, 10) || 25));
    const breakMinutes = Math.min(30, Math.max(1, Number.parseInt(req.body.breakMinutes, 10) || 5));
    await db.query('INSERT INTO user_preferences (user_id, pomodoro_enabled, focus_minutes, break_minutes) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE pomodoro_enabled = VALUES(pomodoro_enabled), focus_minutes = VALUES(focus_minutes), break_minutes = VALUES(break_minutes)', [req.user.userId, pomodoroEnabled ? 1 : 0, focusMinutes, breakMinutes]);
    res.json({ preferences: { pomodoroEnabled, focusMinutes, breakMinutes } });
  } catch (error) { next(error); }
});

module.exports = router;
