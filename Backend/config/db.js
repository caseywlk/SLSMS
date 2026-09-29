const mysql = require('mysql2');
require('dotenv').config();

const pool = mysql.createPool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  dateStrings: true
});

// Booking times are stored with NOW(); pin the session clock so a hosted server in UTC matches Malawi time (e.g. DB_TIMEZONE=+02:00).
if (process.env.DB_TIMEZONE) pool.on('connection', (connection) => connection.query('SET time_zone = ?', [process.env.DB_TIMEZONE]));

const db = pool.promise();

module.exports = db;
