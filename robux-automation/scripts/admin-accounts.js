#!/usr/bin/env node

// Dashboard accounts from the command line — for when nobody can log in to
// do it from /admin.html (lost owner password, first setup).
//
//   node scripts/admin-accounts.js list
//   node scripts/admin-accounts.js owner <username>      create the owner, or reset the owner's password
//   node scripts/admin-accounts.js admin <username>      create an admin, or reset that admin's password
//
// Passwords are generated here, stored only as a bcrypt hash, and printed
// once. They cannot be read back later — run the command again to reset.
//
// Needs DATABASE_URL pointing at the real database (config/.env, .env.local,
// or ../.env.local as written by `vercel env pull`). It refuses to run against
// the in-memory fallback, where an account would vanish on exit.

const path = require('path');
const crypto = require('crypto');
// First one found wins: a DATABASE_URL set in the shell beats every file, so
// `$env:DATABASE_URL="..."; node scripts/admin-accounts.js ...` always goes
// where you pointed it, whatever a stale .env.local says.
require('dotenv').config({ path: path.join(__dirname, '../.env.local'), quiet: true });
require('dotenv').config({ path: path.join(__dirname, '../../.env.local'), quiet: true });
require('dotenv').config({ path: path.join(__dirname, '../config/.env'), quiet: true });

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set. Copy the production connection string from the Neon console.');
  process.exit(1);
}

// Which database this is about to change, without printing the secret, so
// the wrong one is noticed before anything is written.
try {
  const target = new URL(process.env.DATABASE_URL);
  console.log(`Database: ${target.hostname.split('.')[0]} / ${target.pathname.slice(1)}`);
} catch {
  console.error('DATABASE_URL is not a valid postgres:// URL.');
  process.exit(1);
}

const bcrypt = require('bcrypt');
const { db } = require('../src/models/connection');

const USERNAME_PATTERN = /^[A-Za-z0-9_.-]{3,32}$/;

const q = (method, sql, params = []) => new Promise((resolve, reject) => {
  db[method](sql, params, function done(error, result) {
    if (error) reject(error);
    else resolve(method === 'run' ? { changes: this.changes } : result);
  });
});

// 20 characters from an alphabet without look-alikes (0/O, 1/l/I).
function generatePassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(20);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

async function ensureRoleColumn() {
  // Same statements the deploy-time migration runs; harmless if already done.
  await q('run', "ALTER TABLE admins ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'admin'");
  await q('run', `UPDATE admins SET role = 'owner'
    WHERE id = (SELECT MIN(id) FROM admins)
      AND NOT EXISTS (SELECT 1 FROM admins WHERE role = 'owner')`);
}

async function list() {
  const rows = await q('all', `SELECT id, username, role, created_at FROM admins
    ORDER BY CASE WHEN role = 'owner' THEN 0 ELSE 1 END, id`);
  if (!rows.length) console.log('No dashboard accounts yet.');
  rows.forEach((r) => console.log(`${String(r.id).padEnd(4)} ${r.role.padEnd(6)} ${r.username}`));
}

async function upsert(role, username) {
  if (!USERNAME_PATTERN.test(username || '')) {
    throw new Error('Username: 3-32 characters, letters, digits, _ . - only.');
  }

  const password = generatePassword();
  const hash = await bcrypt.hash(password, 12);
  const existing = await q('get', 'SELECT id, role FROM admins WHERE username = ?', [username]);

  if (role === 'owner') {
    const owner = await q('get', "SELECT id, username FROM admins WHERE role = 'owner'");
    if (owner && owner.username !== username) {
      throw new Error(`"${owner.username}" is already the owner. Run: owner ${owner.username}  to reset its password.`);
    }
  } else if (existing && existing.role === 'owner') {
    throw new Error(`"${username}" is the owner. Use: owner ${username}`);
  }

  if (existing) {
    await q('run', 'UPDATE admins SET password_hash = ?, role = ? WHERE id = ?', [hash, role, existing.id]);
  } else {
    await q('run', 'INSERT INTO admins (username, password_hash, role) VALUES (?, ?, ?)', [username, hash, role]);
  }

  // Signed-in sessions for this account keep working with the old password
  // until they expire; that is fine for a reset by the account's own holder.
  console.log('');
  console.log(`  ${existing ? 'Password reset' : 'Created'}: ${role}`);
  console.log(`  Login page : https://rbx.mn/admin-login.html`);
  console.log(`  Username   : ${username}`);
  console.log(`  Password   : ${password}`);
  console.log('');
  console.log('  Shown once. Save it in a password manager; change it under Аккаунт after logging in.');
}

(async () => {
  const [command, username] = process.argv.slice(2);
  try {
    await ensureRoleColumn();
    if (command === 'list') await list();
    else if (command === 'owner' || command === 'admin') await upsert(command, username);
    else {
      console.log('Usage:\n  node scripts/admin-accounts.js list\n  node scripts/admin-accounts.js owner <username>\n  node scripts/admin-accounts.js admin <username>');
      process.exitCode = 1;
    }
  } catch (error) {
    console.error('Error:', error.message);
    process.exitCode = 1;
  }
  process.exit();
})();
