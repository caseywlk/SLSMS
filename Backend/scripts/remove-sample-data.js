// Removes the made-up "sample week" (inactive "Sample student" accounts at @sample.invalid, with their sessions
// and ratings) that an earlier version could add. Seat values must come only from real students.
// The server runs this at start-up; it can also be run by hand:  npm run sample-data:remove
require('dotenv').config({ quiet: true });
const db = require('../config/db');

const SAMPLE_DOMAIN = 'sample.invalid';

async function removeSampleData() {
  const [users] = await db.query('SELECT user_id FROM users WHERE email LIKE ?', [`%@${SAMPLE_DOMAIN}`]);
  const userIds = users.map((row) => row.user_id);
  if (!userIds.length) return 0;
  const [bookings] = await db.query('SELECT booking_id FROM bookings WHERE user_id IN (?)', [userIds]);
  const ids = bookings.map((row) => row.booking_id);
  for (let index = 0; index < ids.length; index += 5000) {
    const chunk = ids.slice(index, index + 5000);
    await db.query('DELETE FROM seat_feedback WHERE booking_id IN (?)', [chunk]);
    await db.query('DELETE FROM checkins WHERE booking_id IN (?)', [chunk]);
    await db.query('DELETE FROM notifications WHERE booking_id IN (?)', [chunk]);
  }
  await db.query('DELETE FROM audit_logs WHERE user_id IN (?)', [userIds]);
  await db.query('DELETE FROM notifications WHERE user_id IN (?)', [userIds]);
  await db.query('DELETE FROM bookings WHERE user_id IN (?)', [userIds]);
  await db.query('DELETE FROM users WHERE user_id IN (?)', [userIds]);
  // Busy times and popularity are rebuilt from what is left (real bookings only).
  await require('../services/library').refreshDemandProfiles();
  return ids.length;
}

module.exports = { removeSampleData };

if (require.main === module) (async () => {
  try {
    const removed = await removeSampleData();
    console.log(removed ? `Removed ${removed} made-up sample bookings and their students and ratings.` : 'No sample data to remove.');
    process.exit(0);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
})();
