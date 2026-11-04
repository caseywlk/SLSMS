const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const path = require('path');
const cron = require('node-cron');

dotenv.config();

const db = require('./config/db');
const { bootstrapDatabase, maintainBookings, refreshDemandProfiles } = require('./services/library');
const { removeSampleData } = require('./scripts/remove-sample-data');

const app = express();

// Behind a host's proxy (Render, Railway): use the visitor's real address (needed for the library Wi-Fi check on QR check-in).
// Only the one proxy hop in front of the app is trusted, so visitors cannot fake their address. TRUST_PROXY overrides it.
app.set('trust proxy', process.env.TRUST_PROXY ? (Number(process.env.TRUST_PROXY) || false) : (process.env.RENDER || process.env.RAILWAY_ENVIRONMENT ? 1 : false));
app.use(cors());
app.use(express.json());
// Keeps the site out of search results during development. Set ALLOW_SEARCH_INDEXING=true when it is ready to launch.
app.use((req, res, next) => {
  if (process.env.ALLOW_SEARCH_INDEXING !== 'true') res.set('X-Robots-Tag', 'noindex, nofollow');
  next();
});
app.use(express.static(path.join(__dirname, '../Frontend')));

app.use('/api/auth', require('./routes/auth'));
app.use('/api/seats', require('./routes/seats'));
app.use('/api/bookings', require('./routes/bookings'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/messages', require('./routes/messages'));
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
  // Sign-in tokens are signed with JWT_SECRET; without it nobody could sign in safely.
  if (!process.env.JWT_SECRET) {
    console.error("JWT_SECRET is not set. Add it to Backend/.env (or the host's environment) and start again.");
    process.exit(1);
  }
  try {
    console.log(`Connecting to MySQL at ${process.env.DB_HOST || '(DB_HOST not set)'}:${process.env.DB_PORT || 3306}, database ${process.env.DB_NAME || '(DB_NAME not set)'}`);
    await waitForDatabase();
    await bootstrapDatabase();
    // Made-up "sample week" records from an earlier version are removed, so seat values come only from real use.
    await removeSampleData().then((removed) => removed && console.log(`Removed ${removed} made-up sample bookings.`)).catch((error) => console.error('Sample data not removed:', error.message));
    await maintainBookings();
    cron.schedule('* * * * *', () => maintainBookings().catch((error) => console.error('Booking maintenance failed:', error.message)));
    // Demand profiles are rebuilt once a day (02:15), plus once at start-up so new deployments have data.
    const refreshDemand = () => refreshDemandProfiles().then((result) => console.log(`Demand profiles refreshed (${result.historyDays} days of history${result.ready ? '' : ', using default limits until 7 days'})`)).catch((error) => console.error('Demand profile refresh failed:', error.message));
    cron.schedule('15 2 * * *', refreshDemand);
    refreshDemand();
    app.listen(process.env.PORT || 5000, () => console.log(`Server running on port ${process.env.PORT || 5000}`));
  } catch (error) {
    console.error('MySQL connection or setup failed:', describeError(error));
    process.exit(1);
  }
}

startServer();
