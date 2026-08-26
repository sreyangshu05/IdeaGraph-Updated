const { Client } = require('pg');
(async () => {
  const client = new Client({
    host: process.env.PG_HOST || 'localhost',
    port: Number(process.env.PG_PORT || 5432),
    user: process.env.PG_USER || 'postgres',
    password: process.env.PG_PASSWORD || 'changeme',
    database: 'postgres'
  });
  await client.connect();
  await client.query('CREATE DATABASE knowledge_map');
  console.log('created knowledge_map');
  await client.end();
})().catch(err => { console.error(err.message); process.exit(1); });