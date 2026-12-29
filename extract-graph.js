const dns = require("dns");
dns.setServers(['8.8.8.8','8.8.4.4']);

require('dotenv').config();
const fs = require('fs');

const neo4j = require('neo4j-driver');
const pdf = require('pdf-parse');
const {RecursiveCharacterTextSplitter} = require('@langchain/textsplitters');
const {ChatOllama} = require('@langchain/ollama');

async function main() {
  console.log("1. Parsing and chunking PDF...");
  const dataBuffer = fs.readFileSync('2023-24 Financial Statement.pdf');
  const result = await pdf(dataBuffer);


  const splitter = new RecursiveCharacterTextSplitter({
    chunkSize:1000,
    chunkOverlap:200,
  });
  const docs = await splitter.createDocuments([result.text]);

  console.log(`2. Total chunks: ${docs.length}`);
    const llm = new ChatOllama({
      model:"qwen2.5",
      baseUrl: process.env.OLLAMA_BASE_URL || "http://localhost:11434",
      temperature: 0,
      format: "json",
    });

    const buildPrompt = (currentChunk , prevChunkTail) => `
Extract key financial and governance entities and their relationships from the CURRENT TEXT below.
Use ONLY these entity labels: Organization, Risk, Person, Committee, Control.
Use ONLY these relationship types: FACES_RISK, OVERSEES, MITIGATES, USES_CONTROL, OPERATES.
Do NOT extract generic pronouns like "it", "they", "this", or "the company". Use the full entity name when clear from context.
Skip anything not directly written. Do not make up names, and write 'St Barnabas CE Multi Academy Trust' instead of 'Academy Trust'
Keep every source and target short (1 to 4 words max, NO full sentences), and use Title Case (e.g., "Risk Register", "Going Concern Risk", "Staff Costs").
Return ONLY valid JSON in this exact structure:
{
  "triples": [
    {
      "source": "exact entity name",
      "sourceLabel": "Organization",
      "relationship": "FACES_RISK",
      "target": "exact entity name",
      "targetLabel": "Risk"
    }
  ]
}

Document: St Barnabas Church of England Multi Academy Trust — 2023-24 Financial Statement
Previous chunk ending (for pronoun resolution ONLY — do not extract from here):
"${prevChunkTail}"

CURRENT TEXT (extract triples from this section):
${currentChunk}
`;



  const labels = new Set(['Organization', 'Risk', 'Control', 'Person', 'Committee']);
  const rels = new Set(['FACES_RISK', 'OVERSEES', 'MITIGATES', 'USES_CONTROL', 'OPERATES']);
  const norm = s => typeof s !== 'string' ? '' :
      /^((the )?(academy )?trust|st barnabas\b.*\btrust)$/i.test(s.trim())
          ? 'St Barnabas CE Multi Academy Trust' : s.trim();


const FILE = 'checkpoint.json';
const saved = fs.existsSync(FILE)
    ? JSON.parse(fs.readFileSync(FILE, 'utf8'))
    : { lastChunk: -1, triples: [] };

const start = saved.lastChunk + 1;
const end = docs.length;
const allTriples = saved.triples;
console.log(`Resuming from chunk ${start} of ${end}`);


  const driver = neo4j.driver(
      process.env.NEO4J_URI,
      neo4j.auth.basic(process.env.NEO4J_USERNAME, process.env.NEO4J_PASSWORD)
  );
  const session = driver.session();

  try {
      await driver.getServerInfo();
      console.log("Connected to Neo4j successfully");


      for (let i = start; i < end; i++) {
          console.log(`\n[${i + 1}/${end}] Processing chunk ${i}...`);
          const currentChunk = docs[i].pageContent;
          const prevChunkTail = i > 0 ? docs[i - 1].pageContent.slice(-300) : "None (start of document)";

        
          try {
              const response = await llm.invoke(buildPrompt(currentChunk, prevChunkTail));
              const parsed = JSON.parse(response.content);

              const clean = (parsed.triples || []).filter(Boolean)
                  .map(t => ({ ...t, source: norm(t.source), target: norm(t.target) }))
                  .filter(t => t.source && t.target && t.source.toLowerCase() !== t.target.toLowerCase()
                      && labels.has(t.sourceLabel) && labels.has(t.targetLabel) && rels.has(t.relationship)
                      && t.source.length <= 50 && t.target.length <= 50);

              for (const t of clean) {
                  await session.run(
                      `MERGE (s:${t.sourceLabel} {name: $source})
                       MERGE (e:${t.targetLabel} {name: $target})
                       MERGE (s)-[r:${t.relationship}]->(e)
                       ON CREATE SET r.chunk = $chunk`,
                      { source: t.source, target: t.target, chunk: neo4j.int(i) }
                  );
              }

              allTriples.push(...clean.map(t => ({ ...t, chunk: i })));
              fs.writeFileSync(FILE, JSON.stringify({ lastChunk: i, triples: allTriples }, null, 2));
              console.log(`Saved ${clean.length} triples from chunk ${i}`);
          } catch (err) {
              console.error(`Skipped chunk ${i}:`, err.message);
          }
      }

     
      console.log(`\nDone! Saved backup to checkpoint.json (${allTriples.length} triples).`);
  } finally {
      await session.close();
      await driver.close();
  }
}

main().catch(err => console.error("Extraction Error:", err));