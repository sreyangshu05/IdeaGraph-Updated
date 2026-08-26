/**
 * scripts/fallback-seed.js
 * Usage: node scripts/fallback-seed.js --db neo4j
 * or:    node scripts/fallback-seed.js --db postgres
 *
 * This script inserts sample nodes/edges/groups into either Neo4j or Postgres.
 * It reads DB connection info from env (see .env.example).
 */

const argv = require('minimist')(process.argv.slice(2));
const db = argv.db || 'neo4j';

require('dotenv').config();
const sampleNodes = [
  { title: 'User Journey', description: 'Steps a user takes from signup to activation', tags: ['product', 'ux'] },
  { title: 'Onboarding Email', description: 'Email sequence to onboard new users', tags: ['growth', 'content'] },
  { title: 'Analytics Events', description: 'Key events to instrument', tags: ['data', 'product'] },
  { title: 'Feature Flagging', description: 'Plan to roll out features safely', tags: ['engineering', 'ops'] },
  { title: 'Customer Interview Notes', description: 'Pain points and quotes', tags: ['research'] },
];

const sampleEdges = [
  { from: 0, to: 1, label: 'informs', directed: true },
  { from: 0, to: 2, label: 'requires', directed: true },
  { from: 4, to: 0, label: 'validates', directed: false },
  { from: 3, to: 2, label: 'controls', directed: true },
];

async function seedNeo4j() {
  const neo4j = require('neo4j-driver');
  const uri = process.env.NEO4J_URI || 'bolt://localhost:7687';
  const user = process.env.NEO4J_USER || 'neo4j';
  const password = process.env.NEO4J_PASSWORD || 'changeme';
  const driver = neo4j.driver(uri, neo4j.auth.basic(user, password));
  const session = driver.session();
  try {
    console.log('Clearing existing nodes (labels: Node, Group) ...');
    await session.run(`MATCH (n) DETACH DELETE n`);
    console.log('Seeding sample nodes...');
    const created = [];
    for (const n of sampleNodes) {
      const res = await session.run(
        `CREATE (a:Node {id: randomUUID(), title:$title, description:$desc, tags:$tags, createdAt:datetime()}) RETURN a`,
        { title: n.title, desc: n.description, tags: n.tags }
      );
      created.push(res.records[0].get('a').properties);
    }
    console.log('Seeding sample edges...');
    for (const e of sampleEdges) {
      const fromTitle = sampleNodes[e.from].title;
      const toTitle = sampleNodes[e.to].title;
      await session.run(
        `MATCH (f:Node {title:$from}), (t:Node {title:$to})
         CREATE (f)-[:RELATED {label:$label, directed:$directed, createdAt:datetime()}]->(t)`,
        { from: fromTitle, to: toTitle, label: e.label, directed: e.directed }
      );
    }
    console.log('Neo4j seeding complete.');
  } finally {
    await session.close();
    await driver.close();
  }
}

async function seedPostgres() {
  const { Client } = require('pg');
  const client = new Client({
    host: process.env.PG_HOST || 'localhost',
    port: process.env.PG_PORT || 5432,
    database: process.env.PG_DB || 'knowledge_map',
    user: process.env.PG_USER || 'postgres',
    password: process.env.PG_PASSWORD || 'changeme',
  });
  await client.connect();
  try {
    console.log('Creating tables if missing...');
    await client.query(`
      CREATE EXTENSION IF NOT EXISTS pgcrypto;
      CREATE TABLE IF NOT EXISTS nodes (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        title text,
        description text,
        tags text[],
        created_at timestamptz DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS edges (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        from_id uuid REFERENCES nodes(id) ON DELETE CASCADE,
        to_id uuid REFERENCES nodes(id) ON DELETE CASCADE,
        label text,
        directed boolean DEFAULT true,
        created_at timestamptz DEFAULT now()
      );
    `);
    console.log('Clearing existing data...');
    await client.query(`DELETE FROM edges; DELETE FROM nodes;`);
    console.log('Inserting sample nodes...');
    const ids = [];
    for (const n of sampleNodes) {
      const res = await client.query(
        `INSERT INTO nodes (title, description, tags) VALUES ($1,$2,$3) RETURNING id`,
        [n.title, n.description, n.tags]
      );
      ids.push(res.rows[0].id);
    }
    console.log('Inserting sample edges...');
    for (const e of sampleEdges) {
      await client.query(
        `INSERT INTO edges (from_id, to_id, label, directed) VALUES ($1,$2,$3,$4)`,
        [ids[e.from], ids[e.to], e.label, e.directed]
      );
    }
    console.log('Postgres seeding complete.');
  } finally {
    await client.end();
  }
}

(async () => {
  try {
    if (db === 'neo4j') {
      await seedNeo4j();
    } else {
      await seedPostgres();
    }
    console.log('Done.');
  } catch (err) {
    console.error('Seeding failed:', err);
    process.exit(1);
  }
})();


