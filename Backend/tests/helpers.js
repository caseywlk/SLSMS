// Shared set-up for the integration tests. Each suite runs against its own throwaway MySQL database
// (created and dropped here), so tests never touch real data.
// Needs a local MySQL; set TEST_DB_HOST / TEST_DB_USER / TEST_DB_PASSWORD if not root with no password.
const path = require('path');
const mysql = require('mysql2/promise');
const jwt = require('jsonwebtoken');
const express = require('express');

const connectionOptions = {
  host: process.env.TEST_DB_HOST || '127.0.0.1',
  user: process.env.TEST_DB_USER || 'root',
  password: process.env.TEST_DB_PASSWORD || '',
};

function createReporter() {
  let failures = 0;
  const check = (label, ok, detail = '') => {
    if (!ok) failures += 1;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
  };
  return { check, failures: () => failures };
}

// Creates an empty database, points the app at it, builds the schema, and starts the API routes on a free port.
async function setUp(databaseName) {
  const server = await mysql.createConnection(connectionOptions);
  await server.query(`DROP DATABASE IF EXISTS \`${databaseName}\``);
  await server.query(`CREATE DATABASE \`${databaseName}\``);
  await server.end();

  Object.assign(process.env, { DB_HOST: connectionOptions.host, DB_USER: connectionOptions.user, DB_PASSWORD: connectionOptions.password, DB_NAME: databaseName, JWT_SECRET: 'integration-test-secret' });
  const backend = path.join(__dirname, '..');
  const db = require(path.join(backend, 'config/db'));
  const library = require(path.join(backend, 'services/library'));
  await library.bootstrapDatabase();
  // Open all day, so the tests do not depend on the time they are run (suites that test hours set their own).
  await db.query("UPDATE system_settings SET setting_value = '00:00' WHERE setting_key IN ('library_open', 'library_open_sunday', 'library_close')");

  const app = express();
  app.use(express.json());
  app.use('/api/auth', require(path.join(backend, 'routes/auth')));
  app.use('/api/seats', require(path.join(backend, 'routes/seats')));
  app.use('/api/bookings', require(path.join(backend, 'routes/bookings')));
  app.use('/api/admin', require(path.join(backend, 'routes/admin')));
  app.use('/api/camera', require(path.join(backend, 'routes/cameraIngest')));
  app.use('/api/messages', require(path.join(backend, 'routes/messages')));
  const listener = app.listen(0);
  const base = `http://127.0.0.1:${listener.address().port}/api`;

  const token = (userId, role) => jwt.sign({ userId, role }, 'integration-test-secret');
  const call = async (method, route, who, body) => {
    const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', ...(who ? { Authorization: `Bearer ${token(...who)}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json() };
  };
  const addStudent = async (name) => (await db.query("INSERT INTO users (student_id, full_name, email, password_hash, role, is_active, created_at) VALUES (?, ?, ?, 'x', 'Student', 1, NOW())", [name, `Student ${name}`, `${name.toLowerCase()}@test.mw`]))[0].insertId;
  const seatId = async (code) => (await db.query('SELECT seat_id FROM seats WHERE seat_code = ?', [code]))[0][0].seat_id;
  const seatStatus = async (code) => (await db.query('SELECT status FROM seats WHERE seat_code = ?', [code]))[0][0].status;
  const [[staff]] = await db.query("SELECT user_id FROM users WHERE role = 'Staff' LIMIT 1");
  const librarian = [staff.user_id, 'librarian'];

  const tearDown = async () => {
    listener.close();
    await db.end();
    const cleanup = await mysql.createConnection(connectionOptions);
    await cleanup.query(`DROP DATABASE IF EXISTS \`${databaseName}\``);
    await cleanup.end();
  };

  return { db, library, call, base, addStudent, seatId, seatStatus, librarian, tearDown };
}

// Runs a suite and exits with a failing code if any check failed.
function run(name, suite) {
  const reporter = createReporter();
  console.log(`\n=== ${name} ===`);
  suite(reporter.check)
    .then(() => {
      console.log(reporter.failures() ? `${reporter.failures()} FAILED` : 'ALL PASSED');
      process.exit(reporter.failures() ? 1 : 0);
    })
    .catch((error) => {
      console.error('ERROR', error);
      process.exit(1);
    });
}

module.exports = { run, setUp };
