const express = require('express');
const db = require('../config/db');

const router = express.Router();

router.post('/observations', async (req, res, next) => {
  const integrationKey = process.env.CAMERA_INGEST_KEY;
  if (!integrationKey) return res.status(503).json({ error: 'Camera integration is not configured. Set CAMERA_INGEST_KEY first.' });
  if (req.get('x-camera-key') !== integrationKey) return res.status(401).json({ error: 'Invalid camera integration key.' });

  const cameraName = String(req.body.cameraName || '').trim().slice(0, 100);
  const observations = Array.isArray(req.body.observations) ? req.body.observations : [];
  if (!cameraName || !observations.length || observations.length > 200) return res.status(400).json({ error: 'Provide a camera name and between 1 and 200 observations.' });
  if (observations.some((item) => !item || typeof item.isOccupied !== 'boolean' || !String(item.seatCode || '').trim())) return res.status(400).json({ error: 'Every observation requires a seatCode and boolean isOccupied value.' });

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const results = [];
    for (const observation of observations) {
      const seatCode = String(observation.seatCode).trim().toUpperCase();
      const confidence = observation.confidence === undefined || observation.confidence === null ? null : Number(observation.confidence);
      if (confidence !== null && (!Number.isFinite(confidence) || confidence < 0 || confidence > 1)) throw Object.assign(new Error(`Invalid confidence for ${seatCode}. Use a value from 0 to 1.`), { status: 400 });
      const [seats] = await connection.query('SELECT seat_id, seat_code, status FROM seats WHERE seat_code = ? AND is_enabled = 1 FOR UPDATE', [seatCode]);
      if (!seats.length) throw Object.assign(new Error(`Unknown enabled seat code: ${seatCode}.`), { status: 404 });
      const seat = seats[0];
      const [bookings] = await connection.query("SELECT booking_id FROM bookings WHERE seat_id = ? AND status IN ('upcoming', 'active') FOR UPDATE", [seat.seat_id]);
      await connection.query('INSERT INTO camera_observations (camera_name, seat_id, is_occupied, confidence, observed_at, created_at) VALUES (?, ?, ?, ?, NOW(), NOW())', [cameraName, seat.seat_id, observation.isOccupied ? 1 : 0, confidence]);
      if (!bookings.length && seat.status !== 'out_of_service') await connection.query("UPDATE seats SET status = ? WHERE seat_id = ?", [observation.isOccupied ? 'occupied' : 'available', seat.seat_id]);
      results.push({ seatCode: seat.seat_code, isOccupied: observation.isOccupied, bookingProtected: Boolean(bookings.length) });
    }
    await connection.commit();
    res.status(202).json({ message: 'Camera observations accepted.', observations: results });
  } catch (error) {
    await connection.rollback();
    next(error);
  } finally {
    connection.release();
  }
});

module.exports = router;
