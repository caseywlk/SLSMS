const express = require('express');
const jwt = require('jsonwebtoken');
const db = require('../config/db');
const { normaliseRole } = require('../middleware/auth');

const router = express.Router();

// Accepts either an external detector's integration key or a signed-in, still active staff member (the in-app phone camera station).
async function isAuthorisedCamera(req) {
  const integrationKey = process.env.CAMERA_INGEST_KEY;
  if (integrationKey && req.get('x-camera-key') === integrationKey) return true;
  const token = String(req.get('authorization') || '').split(' ')[1];
  if (!token) return false;
  let decoded;
  try { decoded = jwt.verify(token, process.env.JWT_SECRET); } catch { return false; }
  const [[account]] = await db.query('SELECT role, is_active FROM users WHERE user_id = ?', [decoded.userId]);
  return Boolean(account && Number(account.is_active) && ['librarian', 'admin'].includes(normaliseRole(account.role)));
}

// Cameras only confirm what they see; they never change seat status or bookings.
// Librarians compare these observations with bookings on the Cameras page.
router.post('/observations', async (req, res, next) => {
  if (!await isAuthorisedCamera(req).catch(() => false)) return res.status(401).json({ error: 'Sign in as library staff or provide a valid camera integration key.' });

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
      const [seats] = await connection.query('SELECT seat_id, seat_code FROM seats WHERE seat_code = ? AND is_enabled = 1', [seatCode]);
      if (!seats.length) throw Object.assign(new Error(`Unknown enabled seat code: ${seatCode}.`), { status: 404 });
      const occupied = observation.isOccupied ? 1 : 0;
      await connection.query('INSERT INTO camera_observations (camera_name, seat_id, is_occupied, confidence, observed_at, created_at) VALUES (?, ?, ?, ?, NOW(), NOW())', [cameraName, seats[0].seat_id, occupied, confidence]);
      // Keep the seat's current camera state and when it last changed, for "away for 10 minutes" style checks.
      await connection.query('INSERT INTO camera_seat_state (seat_id, camera_name, is_occupied, confidence, state_since, last_seen) VALUES (?, ?, ?, ?, NOW(), NOW()) ON DUPLICATE KEY UPDATE state_since = IF(is_occupied = ?, state_since, NOW()), camera_name = ?, confidence = ?, last_seen = NOW(), is_occupied = ?', [seats[0].seat_id, cameraName, occupied, confidence, occupied, cameraName, confidence, occupied]);
      results.push({ seatCode: seats[0].seat_code, isOccupied: observation.isOccupied });
    }
    await connection.commit();
    res.status(202).json({ message: 'Camera observations recorded.', observations: results });
  } catch (error) {
    await connection.rollback();
    next(error);
  } finally {
    connection.release();
  }
});

module.exports = router;
