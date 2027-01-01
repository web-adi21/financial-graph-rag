require('dns').setServers(['8.8.8.8', '8.8.4.4']);
require('dotenv').config();
const fs = require('fs');
const neo4j = require('neo4j-driver');

async function main() {
  const driver = neo4j.driver(
    process.env.NEO4J_URI,
    neo4j.auth.basic(process.env.NEO4J_USERNAME, process.env.NEO4J_PASSWORD)
  );
  const session = driver.session();

  try {
    // 1. Export all relationships from AuraDB
    const relRes = await session.run(`
      MATCH (s)-[r]->(e)
      RETURN labels(s)[0] AS sourceLabel,
             s.name AS source,
             type(r) AS relationship,
             labels(e)[0] AS targetLabel,
             e.name AS target,
             r.chunk AS chunk
      ORDER BY chunk, source, relationship, target
    `);

    const triples = relRes.records.map(rec => {
      const rawChunk = rec.get('chunk');
      return {
        sourceLabel: rec.get('sourceLabel'),
        source: rec.get('source'),
        relationship: rec.get('relationship'),
        targetLabel: rec.get('targetLabel'),
        target: rec.get('target'),
        chunk: rawChunk && typeof rawChunk.toNumber === 'function' ? rawChunk.toNumber() : rawChunk
      };
    });

    fs.writeFileSync('aura-backup.json', JSON.stringify(triples, null, 2));
    console.log(`Saved ${triples.length} unique relationships to aura-backup.json`);

    // 2. Scan all nodes for duplicates
    const nodeRes = await session.run(`
      MATCH (n)
      RETURN labels(n)[0] AS label, n.name AS name
      ORDER BY toLower(n.name)
    `);

    const nodes = nodeRes.records.map(r => ({
      label: r.get('label'),
      name: r.get('name')
    }));
    console.log(`Total nodes checked: ${nodes.length}`);

    const byKey = new Map();
    for (const n of nodes) {
      const key = String(n.name || '').trim().toLowerCase();
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(`${n.label}: ${n.name}`);
    }

    console.log('\n--- EXACT / CASE / LABEL DUPLICATES ---');
    for (const [key, variants] of byKey.entries()) {
      if (variants.length > 1) {
        console.log(`  "${key}" -> ${variants.join(' | ')}`);
      }
    }

    const keywords = ['register', 'board', 'trustee', 'cyber', 'going concern', 'audit', 'committee'];
    console.log('\n--- KEYWORD GROUP CHECK ---');
    for (const kw of keywords) {
      const hits = nodes.filter(n => String(n.name || '').toLowerCase().includes(kw));
      if (hits.length > 1) {
        console.log(`  [${kw}]: ${hits.map(h => `${h.label}: ${h.name}`).join(' | ')}`);
      }
    }

    console.log('\n--- CHUNK 126 (16 triples) ---');
    triples
      .filter(t => t.chunk === 126)
      .forEach(t => console.log(`  [${t.sourceLabel}] ${t.source} -${t.relationship}-> [${t.targetLabel}] ${t.target}`));
  } finally {
    await session.close();
    await driver.close();
  }
}

main().catch(err => console.error('Export Error:', err));