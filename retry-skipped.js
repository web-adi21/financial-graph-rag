require('dns').setServers(['8.8.8.8', '8.8.4.4']);
require('dotenv').config();
const fs = require('fs');
const neo4j = require('neo4j-driver');
const pdf = require('pdf-parse');
const { RecursiveCharacterTextSplitter } = require('@langchain/textsplitters');
const { ChatOllama } = require('@langchain/ollama');

const SKIPPED = [9, 10, 46, 52, 101, 107, 126, 127, 128];
const labels = new Set(['Organization', 'Risk', 'Control', 'Person', 'Committee']);
const rels = new Set(['FACES_RISK', 'OVERSEES', 'MITIGATES', 'USES_CONTROL', 'OPERATES']);
const norm = s => typeof s !== 'string' ? '' :
  /^((the )?(academy )?trust|st barnabas\b.*\btrust)$/i.test(s.trim())
    ? 'St Barnabas CE Multi Academy Trust' : s.trim();

const buildPrompt = (text, prev) => `Extract up to 8 key entities and relationships from CURRENT TEXT (short 1-4 word Title Case names, no sentences, no made-up names).
Labels: Organization, Risk, Person, Committee, Control.
Relationships: FACES_RISK, OVERSEES, MITIGATES, USES_CONTROL, OPERATES.
Use 'St Barnabas CE Multi Academy Trust' for 'Academy Trust'.
Return compact JSON only: {"triples":[{"source":"","sourceLabel":"","relationship":"","target":"","targetLabel":""}]}
Previous context: "${prev}"
CURRENT TEXT: ${text}`;

async function main() {
  const result = await pdf(fs.readFileSync('2023-24 Financial Statement.pdf'));
  const docs = await new RecursiveCharacterTextSplitter({ chunkSize: 1000, chunkOverlap: 200 }).createDocuments([result.text]);
  const llm = new ChatOllama({ model: 'qwen2.5', baseUrl: process.env.OLLAMA_BASE_URL || 'http://localhost:11434', temperature: 0, format: 'json', numPredict: 1024 });
  const cp = JSON.parse(fs.readFileSync('checkpoint.json', 'utf8'));

  const driver = neo4j.driver(process.env.NEO4J_URI, neo4j.auth.basic(process.env.NEO4J_USERNAME, process.env.NEO4J_PASSWORD));
  const session = driver.session();
  let added = 0;

  try {
    for (const i of SKIPPED) {
      try {
        const res = await llm.invoke(buildPrompt(docs[i].pageContent, docs[i - 1].pageContent.slice(-300)));
        const clean = (JSON.parse(res.content).triples || []).filter(Boolean)
          .map(t => ({ ...t, source: norm(t.source), target: norm(t.target) }))
          .filter(t => t.source && t.target && t.source.toLowerCase() !== t.target.toLowerCase()
            && labels.has(t.sourceLabel) && labels.has(t.targetLabel) && rels.has(t.relationship)
            && t.source.length <= 50 && t.target.length <= 50);

        for (const t of clean) {
          await session.run(
            `MERGE (s:${t.sourceLabel} {name: $source}) MERGE (e:${t.targetLabel} {name: $target}) MERGE (s)-[r:${t.relationship}]->(e) ON CREATE SET r.chunk = $chunk`,
            { source: t.source, target: t.target, chunk: neo4j.int(i) }
          );
        }
        cp.triples.push(...clean.map(t => ({ ...t, chunk: i })));
        added += clean.length;
        console.log(`Chunk ${i}: saved ${clean.length} triples`);
      } catch (err) {
        console.log(`Chunk ${i} skipped again: ${err.message}`);
      }
    }
    fs.writeFileSync('checkpoint.json', JSON.stringify(cp, null, 2));
    console.log(`Done! Added ${added} triples. Total in checkpoint.json: ${cp.triples.length}`);
  } finally {
    await session.close();
    await driver.close();
  }
}

main().catch(console.error);