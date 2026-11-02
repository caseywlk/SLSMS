// Messages: each student has one conversation with "Reception" (any librarian or administrator can answer),
// and each librarian has one conversation with the administrators.
const express = require('express');
const db = require('../config/db');
const { verifyToken } = require('../middleware/auth');
const { audit } = require('../services/library');

const router = express.Router();
const MAX_LENGTH = 2000;
const error = (message, status = 400) => Object.assign(new Error(message), { status });

// Which conversations a user can see: their own, plus every Reception conversation (staff) and every librarian's (admins).
function visibleSql(user) {
  if (user.role === 'admin') return { where: '1 = 1', params: [] };
  if (user.role === 'librarian') return { where: "(t.kind = 'reception' OR t.owner_id = ?)", params: [user.userId] };
  return { where: 't.owner_id = ?', params: [user.userId] };
}

async function threadFor(user, threadId) {
  const { where, params } = visibleSql(user);
  const [[thread]] = await db.query(`SELECT t.thread_id, t.kind, t.owner_id FROM message_threads t WHERE t.thread_id = ? AND ${where}`, [threadId, ...params]);
  if (!thread) throw error('Conversation not found.', 404);
  return thread;
}

async function addMessage(threadId, senderId, body) {
  const text = String(body || '').trim();
  if (!text) throw error('Write a message first.');
  if (text.length > MAX_LENGTH) throw error(`Messages can be up to ${MAX_LENGTH} characters.`);
  const [result] = await db.query('INSERT INTO messages (thread_id, sender_id, body, created_at) VALUES (?, ?, ?, NOW())', [threadId, senderId, text]);
  await db.query('UPDATE message_threads SET last_message_at = NOW() WHERE thread_id = ?', [threadId]);
  await markRead(threadId, senderId);
  return result.insertId;
}

async function markRead(threadId, userId) {
  const [[latest]] = await db.query('SELECT COALESCE(MAX(message_id), 0) AS id FROM messages WHERE thread_id = ?', [threadId]);
  await db.query('INSERT INTO message_reads (thread_id, user_id, last_read_id) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE last_read_id = GREATEST(last_read_id, VALUES(last_read_id))', [threadId, userId, latest.id]);
}

async function ownThread(kind, ownerId) {
  await db.query('INSERT IGNORE INTO message_threads (kind, owner_id, created_at) VALUES (?, ?, NOW())', [kind, ownerId]);
  const [[thread]] = await db.query('SELECT thread_id FROM message_threads WHERE kind = ? AND owner_id = ?', [kind, ownerId]);
  return thread.thread_id;
}

// List of conversations, newest first, with unread counts.
router.get('/', verifyToken, async (req, res, next) => {
  try {
    const { where, params } = visibleSql(req.user);
    const [threads] = await db.query(`SELECT t.thread_id AS id, t.kind, t.owner_id AS ownerId, o.full_name AS ownerName, o.student_id AS ownerRegistration, o.role AS ownerRole, t.last_message_at AS lastMessageAt,
        (SELECT body FROM messages m WHERE m.thread_id = t.thread_id ORDER BY m.message_id DESC LIMIT 1) AS lastBody,
        (SELECT COUNT(*) FROM messages m WHERE m.thread_id = t.thread_id AND (m.sender_id IS NULL OR m.sender_id <> ?) AND m.message_id > COALESCE((SELECT r.last_read_id FROM message_reads r WHERE r.thread_id = t.thread_id AND r.user_id = ?), 0)) AS unread
      FROM message_threads t JOIN users o ON o.user_id = t.owner_id
      WHERE ${where} AND t.last_message_at IS NOT NULL ORDER BY t.last_message_at DESC LIMIT 200`, [req.user.userId, req.user.userId, ...params]);
    res.json({ threads: threads.map((thread) => ({ ...thread, unread: Number(thread.unread), mine: Number(thread.ownerId) === Number(req.user.userId) })), unread: threads.reduce((sum, thread) => sum + Number(thread.unread), 0) });
  } catch (err) { next(err); }
});

// One conversation; opening it marks it as read for this user.
router.get('/threads/:id', verifyToken, async (req, res) => {
  try {
    const thread = await threadFor(req.user, req.params.id);
    const [messages] = await db.query("SELECT m.message_id AS id, m.body, m.created_at AS createdAt, m.sender_id AS senderId, COALESCE(u.full_name, 'Deleted user') AS senderName, u.role AS senderRole FROM messages m LEFT JOIN users u ON u.user_id = m.sender_id WHERE m.thread_id = ? ORDER BY m.message_id", [thread.thread_id]);
    await markRead(thread.thread_id, req.user.userId);
    res.json({ thread: { id: thread.thread_id, kind: thread.kind, ownerId: thread.owner_id }, messages: messages.map((message) => ({ ...message, mine: Number(message.senderId) === Number(req.user.userId) })) });
  } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
});

router.post('/threads/:id', verifyToken, async (req, res) => {
  try {
    const thread = await threadFor(req.user, req.params.id);
    const id = await addMessage(thread.thread_id, req.user.userId, req.body.body);
    res.status(201).json({ id, threadId: thread.thread_id });
  } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
});

// Start (or continue) a conversation:
// students and librarians write to { to: 'reception' } / { to: 'admins' }; staff write to a person with { to: userId }.
router.post('/', verifyToken, async (req, res) => {
  try {
    const { role, userId } = req.user;
    let threadId;
    if (req.body.to === 'reception' && role === 'student') threadId = await ownThread('reception', userId);
    else if (req.body.to === 'admins' && role === 'librarian') threadId = await ownThread('admins', userId);
    else if (role !== 'student' && Number(req.body.to)) {
      const [[target]] = await db.query('SELECT user_id, role, full_name FROM users WHERE user_id = ? AND is_active = 1', [Number(req.body.to)]);
      if (!target) throw error('That person was not found or their account is not active.', 404);
      if (target.role === 'Student') threadId = await ownThread('reception', target.user_id);
      else if (target.role === 'Staff' && role === 'admin') threadId = await ownThread('admins', target.user_id);
      else throw error(role === 'librarian' ? 'Librarians can message students, or the administrators.' : 'Administrators can message students and librarians.', 403);
      await audit(db, userId, 'MESSAGE_SENT', 'users', target.user_id, null);
    } else throw error('Choose who to send this message to.');
    const id = await addMessage(threadId, userId, req.body.body);
    res.status(201).json({ id, threadId });
  } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
});

// People staff can start a conversation with (students for everyone at reception; librarians too for administrators).
router.get('/people', verifyToken, async (req, res) => {
  try {
    if (req.user.role === 'student') throw error('Not available.', 403);
    const query = String(req.query.query || '').trim().toLowerCase();
    if (query.length < 2) return res.json({ people: [] });
    const roles = req.user.role === 'admin' ? ['Student', 'Staff'] : ['Student'];
    const value = `%${query}%`;
    const [people] = await db.query('SELECT user_id AS id, full_name AS fullName, student_id AS registrationNumber, email, role FROM users WHERE is_active = 1 AND role IN (?) AND user_id <> ? AND (LOWER(full_name) LIKE ? OR LOWER(email) LIKE ? OR LOWER(student_id) LIKE ?) ORDER BY full_name LIMIT 10', [roles, req.user.userId, value, value, value]);
    res.json({ people });
  } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
});

module.exports = router;
