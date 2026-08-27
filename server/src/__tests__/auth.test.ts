import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import request from 'supertest';
import { makeStore, makeApp, tokenFor, cleanup } from './helpers';
import type { GraphStore } from '../store/graphStore';
import type { Express } from 'express';

describe('Authentication & authorization API', () => {
  let store: GraphStore;
  let dir: string;
  let app: Express;

  beforeEach(() => {
    const made = makeStore();
    store = made.store;
    dir = made.dir;
    store.createGraph('default');
    app = makeApp(store);
  });

  afterEach(() => cleanup(dir));

  test('register creates a user and returns a signed token', async () => {
    const res = await request(app).post('/api/auth/register').send({ email: 'a@example.com', password: 'password123' });
    expect(res.status).toBe(201);
    expect(res.body.token).toBeTruthy();
    expect(res.body.user.email).toBe('a@example.com');
    expect(res.body.user).not.toHaveProperty('passwordHash');
    expect(res.body.user).not.toHaveProperty('passwordSalt');
  });

  test('first registered account in a fresh deployment becomes admin (bootstrap)', async () => {
    const res = await request(app).post('/api/auth/register').send({ email: 'first@example.com', password: 'password123' });
    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('admin');
  });

  test('configured admin email and password are required for bootstrap', async () => {
    const previousEmail = process.env.ADMIN_EMAIL;
    const previousPassword = process.env.ADMIN_PASSWORD;
    process.env.ADMIN_EMAIL = 'owner@example.com';
    process.env.ADMIN_PASSWORD = 'owner-password-123';
    try {
      const wrongEmail = await request(app)
        .post('/api/auth/register')
        .send({ email: 'other@example.com', password: 'owner-password-123' });
      expect(wrongEmail.status).toBe(403);

      const wrongPassword = await request(app)
        .post('/api/auth/register')
        .send({ email: 'owner@example.com', password: 'wrong-password-123' });
      expect(wrongPassword.status).toBe(403);

      const valid = await request(app)
        .post('/api/auth/register')
        .send({ email: 'owner@example.com', password: 'owner-password-123' });
      expect(valid.status).toBe(201);
      expect(valid.body.user.role).toBe('admin');
    } finally {
      if (previousEmail === undefined) delete process.env.ADMIN_EMAIL;
      else process.env.ADMIN_EMAIL = previousEmail;
      if (previousPassword === undefined) delete process.env.ADMIN_PASSWORD;
      else process.env.ADMIN_PASSWORD = previousPassword;
    }
  });

  test('registration cannot self-escalate via a client-supplied role field', async () => {
    // First (bootstrap) account is admin.
    await request(app).post('/api/auth/register').send({ email: 'owner@example.com', password: 'password123' });
    // Second account tries to register as admin → must still be viewer.
    const res = await request(app)
      .post('/api/auth/register')
      .send({ email: 'attacker@example.com', password: 'password123', role: 'admin' });
    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('viewer');
    // And it cannot read the admin-only user list.
    const list = await request(app).get('/api/users').set('Authorization', `Bearer ${res.body.token}`);
    expect(list.status).toBe(403);
  });

  test('register rejects duplicate email', async () => {
    await request(app).post('/api/auth/register').send({ email: 'a@example.com', password: 'password123' });
    const res = await request(app).post('/api/auth/register').send({ email: 'a@example.com', password: 'password123' });
    expect(res.status).toBe(409);
  });

  test('register rejects short password', async () => {
    const res = await request(app).post('/api/auth/register').send({ email: 'a@example.com', password: 'short' });
    expect(res.status).toBe(400);
  });

  test('login succeeds with valid credentials and fails without enumeration', async () => {
    await request(app).post('/api/auth/register').send({ email: 'a@example.com', password: 'password123' });
    const ok = await request(app).post('/api/auth/login').send({ email: 'a@example.com', password: 'password123' });
    expect(ok.status).toBe(200);
    expect(ok.body.token).toBeTruthy();

    const badPw = await request(app).post('/api/auth/login').send({ email: 'a@example.com', password: 'wrongpass' });
    expect(badPw.status).toBe(401);
    const noUser = await request(app).post('/api/auth/login').send({ email: 'nobody@example.com', password: 'wrongpass' });
    expect(noUser.status).toBe(401);
    // Same codes/messages → no user enumeration.
    expect(badPw.body.error.code).toBe(noUser.body.error.code);
  });

  test('protected endpoints reject missing/invalid tokens', async () => {
    const noToken = await request(app).post('/api/graphs/default/nodes').send({ title: 'x' });
    expect(noToken.status).toBe(401);

    const forged = await request(app)
      .post('/api/graphs/default/nodes')
      .set('Authorization', 'Bearer eyJhbGciOiJub25lIn0.hdr.sig')
      .send({ title: 'x' });
    expect(forged.status).toBe(401);

    const badScheme = await request(app)
      .post('/api/graphs/default/nodes')
      .set('Authorization', 'Token abc')
      .send({ title: 'x' });
    expect(badScheme.status).toBe(401);
  });

  test('editor can create a node; viewer cannot', async () => {
    await request(app)
      .post('/api/graphs/default/nodes')
      .set('Authorization', `Bearer ${tokenFor(store, 'u1', 'editor')}`)
      .send({ title: 'ok' })
      .expect(201);

    const viewer = await request(app)
      .post('/api/graphs/default/nodes')
      .set('Authorization', `Bearer ${tokenFor(store, 'u2', 'viewer')}`)
      .send({ title: 'denied' });
    expect(viewer.status).toBe(403);
  });

  test('admin-only user management is protected', async () => {
    const asEditor = await request(app).get('/api/users').set('Authorization', `Bearer ${tokenFor(store, 'u1', 'editor')}`);
    expect(asEditor.status).toBe(403);
    const asAdmin = await request(app).get('/api/users').set('Authorization', `Bearer ${tokenFor(store, 'u2', 'admin')}`);
    expect(asAdmin.status).toBe(200);
  });

  test('admin cannot demote their own role', async () => {
    await request(app).post('/api/auth/register').send({ email: 'boss@example.com', password: 'password123' });
    const login = await request(app).post('/api/auth/login').send({ email: 'boss@example.com', password: 'password123' });
    // Promote to admin via store for the test.
    const user = store.findUserByEmail('boss@example.com')!;
    await store.updateUserRole(user.id, 'admin');

    const res = await request(app)
      .patch(`/api/users/${user.id}/role`)
      .set('Authorization', `Bearer ${login.body.token}`)
      .send({ role: 'viewer' });
    expect(res.status).toBe(400);
  });

  test('me returns current user', async () => {
    const reg = await request(app).post('/api/auth/register').send({ email: 'me@example.com', password: 'password123' });
    const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${reg.body.token}`);
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe('me@example.com');
  });
});
