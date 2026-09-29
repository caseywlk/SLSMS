const express = require('express');
const db = require('../config/db');
const { verifyToken } = require('../middleware/auth');
const { bookingRules, settings } = require('../services/library');
const router = express.Router();
const seatFields = 's.seat_id AS id, s.seat_code AS code, s.section, s.floor, s.has_socket AS socket, s.seat_type AS type, s.layout_zone AS zone, s.layout_style AS layoutStyle, s.layout_row AS layoutRow, s.layout_side AS layoutSide, s.layout_position AS layoutPosition, s.status, b.status AS bookingStatus, b.created_at AS bookingCreatedAt, b.session_start AS sessionStart, b.session_end AS sessionEnd';

router.get('/', verifyToken, async (req, res, next) => {
  try {
    const rules = bookingRules(await settings());
    const filters = ['s.is_enabled = 1']; const values = [];
    if (req.query.floor) { filters.push('s.floor = ?'); values.push(Number(req.query.floor)); }
    if (req.query.section) { filters.push('s.section = ?'); values.push(req.query.section); }
    if (req.query.socket === 'true') filters.push('s.has_socket = 1');
    const [seats] = await db.query(`SELECT ${seatFields} FROM seats s LEFT JOIN bookings b ON b.seat_id = s.seat_id AND b.status IN ('upcoming', 'active') WHERE ${filters.join(' AND ')} ORDER BY s.floor, s.seat_code`, values);
    res.json({ seats, bookingRules: rules });
  } catch (error) { next(error); }
});

router.get('/:id', verifyToken, async (req, res, next) => { try { const [rows] = await db.query(`SELECT ${seatFields} FROM seats s LEFT JOIN bookings b ON b.seat_id = s.seat_id AND b.status IN ('upcoming', 'active') WHERE s.seat_id = ? AND s.is_enabled = 1`, [req.params.id]); if (!rows.length) return res.status(404).json({ error: 'Seat not found.' }); res.json({ seat: rows[0] }); } catch (error) { next(error); } });

module.exports = router;
