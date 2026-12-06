#!/usr/bin/env node
/**
 * Creates the dedicated Meta App Review account (a normal user with its own workspace —
 * SocialDrop has no system-admin role, and this user has none of the admin's data).
 *
 *   node scripts/create-review-user.mjs [--email app-review@socialdrop.online] [--out /root/socialdrop-review-account.txt]
 *
 * - Generates a random password, hashes it with argon2id (same as AuthService) and NEVER prints it.
 * - Writes "email / password" to --out with permissions 600. Prints only the path and the email.
 * - Idempotent: if the user already exists it does nothing (re-run with --rotate to set a new password).
 * - Remember to add the email to REVIEW_MODE_EMAILS so Competencia is hidden and the UI is review-friendly.
 */
import { randomBytes } from 'node:crypto';
import { writeFileSync, chmodSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const argon2 = require('argon2');
const { PrismaClient } = require('@prisma/client');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const email = arg('email', 'app-review@socialdrop.online').toLowerCase().trim();
const out = arg('out', '/root/socialdrop-review-account.txt');
const rotate = process.argv.includes('--rotate');

const prisma = new PrismaClient();
try {
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing && !rotate) {
    console.log(`User ${email} already exists. Nothing changed (use --rotate to set a new password).`);
    process.exit(0);
  }

  const password = randomBytes(15).toString('base64url');
  const passwordHash = await argon2.hash(password, { type: argon2.argon2id });

  if (existing) {
    await prisma.user.update({ where: { id: existing.id }, data: { passwordHash, tokenVersion: { increment: 1 } } });
  } else {
    await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: { email, name: 'Meta App Review', passwordHash, emailVerifiedAt: new Date() },
      });
      const workspace = await tx.workspace.create({ data: { name: 'Meta App Review' } });
      await tx.workspaceMember.create({ data: { workspaceId: workspace.id, userId: user.id, role: 'OWNER' } });
      await tx.user.update({ where: { id: user.id }, data: { lastActiveWorkspaceId: workspace.id } });
    });
  }

  if (existsSync(out)) chmodSync(out, 0o600);
  writeFileSync(out, `SocialDrop – Meta App Review account\nemail: ${email}\npassword: ${password}\n`, { mode: 0o600 });
  chmodSync(out, 0o600);
  console.log(`${existing ? 'Password rotated' : 'User created'}: ${email}`);
  console.log(`Credentials file (mode 600): ${out}`);
} finally {
  await prisma.$disconnect();
}
