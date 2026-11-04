const express = require('express');
const db = require('../config/db');
const { verifyToken } = require('../middleware/auth');
const router = express.Router();
router.get('/', verifyToken, async (req, res, next) => { try { const [notifications] = await db.query('SELECT notif_id AS id, type, message, is_read AS isRead, created_at AS createdAt, booking_id AS bookingId FROM notifications WHERE user_id = ? ORDER BY created_at DESC, notif_id DESC LIMIT 100', [req.user.userId]); res.json({ notifications }); } catch (error) { next(error); } });
router.patch('/:id/read', verifyToken, async (req, res, next) => { try { await db.query('UPDATE notifications SET is_read = 1 WHERE notif_id = ? AND user_id = ?', [req.params.id, req.user.userId]); res.json({ message: 'Notification marked as read.' }); } catch (error) { next(error); } });
router.patch('/read-all', verifyToken, async (req, res, next) => { try { await db.query('UPDATE notifications SET is_read = 1 WHERE user_id = ?', [req.user.userId]); res.json({ message: 'Notifications marked as read.' }); } catch (error) { next(error); } });
module.exports = router;
