const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const path = require('path');
const cron = require('node-cron');

dotenv.config();

const db = require('./config/db');
const { bootstrapDatabase, maintainBookings } = require('./services/library');

const app = express();

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '../Frontend')));

app.use('/api/auth', require('./routes/auth'));
app.use('/api/seats', require('./routes/seats'));
app.use('/api/bookings', require('./routes/bookings'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api/camera', require('./routes/cameraIngest'));

app.get('/api', (req, res) => res.json({ message: 'MUBAS Seat Management API is running' }));
app.use('/api', (req, res) => res.status(404).json({ error: 'Route not found' }));
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(err.status || 500).json({ error: err.message || 'Something went wrong on the server' });
});

const describeError = (error) => [error.code, error.message, ...(error.errors || []).map((inner) => inner.message)].filter(Boolean).join(' | ') || String(error);

// A hosted database may still be starting when the app boots, so retry the first connection briefly.
async function waitForDatabase(attempts = 10) {
  for (let attempt = 1; ; attempt += 1) {
    try { return await db.query('SELECT 1'); } catch (error) {
      if (attempt >= attempts) throw error;
      console.warn(`Database not reachable yet (attempt ${attempt}/${attempts}): ${describeError(error)}`);
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
}

async function startServer() {
  try {
    console.log(`Connecting to MySQL at ${process.env.DB_HOST || '(DB_HOST not set)'}:${process.env.DB_PORT || 3306}, database ${process.env.DB_NAME || '(DB_NAME not set)'}`);
    await waitForDatabase();
    await bootstrapDatabase();
    await maintainBookings();
    cron.schedule('* * * * *', () => maintainBookings().catch((error) => console.error('Booking maintenance failed:', error.message)));
    app.listen(process.env.PORT || 5000, () => console.log(`Server running on port ${process.env.PORT || 5000}`));
  } catch (error) {
    console.error('MySQL connection or setup failed:', describeError(error));
    process.exit(1);
  }
}

startServer();
