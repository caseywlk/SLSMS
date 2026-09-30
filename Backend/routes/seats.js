const express = require('express');
const db = require('../config/db');
const { verifyToken } = require('../middleware/auth');
const { bookingRules, settings } = require('../services/library');
const router = express.Router();
const seatFields = "s.seat_id AS id, s.seat_code AS code, s.section, s.floor, s.has_socket AS socket, s.seat_type AS type, s.layout_zone AS zone, s.layout_style AS layoutStyle, s.layout_row AS layoutRow, s.layout_side AS layoutSide, s.layout_position AS layoutPosition, s.status, COALESCE(b.status, n.status) AS bookingStatus, COALESCE(b.created_at, n.created_at) AS bookingCreatedAt, CASE WHEN b.booking_id IS NULL THEN COALESCE(n.hold_from, n.created_at) END AS bookingHoldFrom, COALESCE(b.session_start, n.session_start) AS sessionStart, COALESCE(b.session_end, n.session_end) AS sessionEnd, (b.booking_id IS NOT NULL AND n.booking_id IS NOT NULL) AS hasNextBooking";
const seatJoins = "LEFT JOIN bookings b ON b.seat_id = s.seat_id AND b.status = 'active' LEFT JOIN bookings n ON n.seat_id = s.seat_id AND n.status = 'upcoming'";

router.get('/', verifyToken, async (req, res, next) => {
  try {
    const rules = bookingRules(await settings());
    const filters = ['s.is_enabled = 1']; const values = [];
    if (req.query.floor) { filters.push('s.floor = ?'); values.push(Number(req.query.floor)); }
    if (req.query.section) { filters.push('s.section = ?'); values.push(req.query.section); }
    if (req.query.socket === 'true') filters.push('s.has_socket = 1');
    const [seats] = await db.query(`SELECT ${seatFields} FROM seats s ${seatJoins} WHERE ${filters.join(' AND ')} ORDER BY s.floor, s.seat_code`, values);
    res.json({ seats, bookingRules: rules });
  } catch (error) { next(error); }
});

router.get('/:id', verifyToken, async (req, res, next) => { try { const [rows] = await db.query(`SELECT ${seatFields} FROM seats s ${seatJoins} WHERE s.seat_id = ? AND s.is_enabled = 1`, [req.params.id]); if (!rows.length) return res.status(404).json({ error: 'Seat not found.' }); res.json({ seat: rows[0] }); } catch (error) { next(error); } });

module.exports = router;
