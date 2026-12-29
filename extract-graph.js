const dns = require("dns");
dns.setServers(['8.8.8.8','8.8.4.4']);

require('dotenv').config();
const fs = require('fs');

const neo4j = require('neo4j-driver');
const pdf = require('pdf-parse');
const {RecursiveCharacterTextSplitter} = require('@langchain/textsplitters');
const {ChatOllama} = require('@langchain/ollama');
const PdfParse = require("pdf-parse");

async function main() {
  console.log("1. Parsing and chunking PDF...");
  const dataBuffer = fs.readFileSync('2023-24 Financial Statement.pdf');
  const result = await pdf(dataBuffer);


  const splitter = new RecursiveCharacterTextSplitter({
    chunkSize:1000,
    chunkOverlap:200,
  });
  const docs = await splitter.createDocuments([result.text]);


  let targetIndex = docs.findIndex(d => d.pageContent.toLowerCase().includes('principal risks'));
  if (targetIndex === -1) targetIndex = 0;
  const currentChunk = docs[targetIndex].pageContent
  const prevChunkTail = targetIndex > 0 ? docs[targetIndex - 1].pageContent.slice(-300) : "None (start of document)";

  console.log(`2. Total chunks: ${docs.length}. Testing chunk index ${targetIndex}:\n`);
    console.log(currentChunk.slice(0, 400) + "...\n");

    const llm = new ChatOllama({
      model:"qwen2.5",
      baseUrl: process.env.OLLAMA_BASE_URL || "http://localhost:11434",
      temperature: 0,
      format: "json",
    });

    const prompt = `
Extract key financial and governance entities and their relationships from the CURRENT TEXT below.
Use ONLY these entity labels: Organization, Risk, Person, Committee, Policy, Control.
Use ONLY these relationship types: FACES_RISK, OVERSEES, MITIGATES, HAS_POLICY, OPERATES.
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


console.log("3. Calling local qwen2.5 (typically takes 15 - 45 s)...");
const response = await llm.invoke(prompt);

console.log("\n--- RAW MODEL OUTPUT ---");
    console.log(response.content);

   try {
    const parsed = JSON.parse(response.content);
    console.log(`\nParsed cleanly! Found ${parsed.triples?.length || 0} raw triples.`);

   
    const labels = new Set(['Organization', 'Risk', 'Control', 'Person', 'Committee']);
    const rels = new Set(['FACES_RISK', 'OVERSEES', 'MITIGATES', 'USES_CONTROL', 'OPERATES']);
    const norm = s => typeof s !== 'string' ? '' :
        /^((the )?(academy )?trust|st barnabas\b.*\btrust)$/i.test(s.trim())
    ? 'St Barnabas CE Multi Academy Trust' : s.trim();

    const clean = (parsed.triples || []).filter(Boolean)
        .map(t => ({ ...t, source: norm(t.source), target: norm(t.target) }))
        .filter(t => t.source && t.target && t.source.toLowerCase() !== t.target.toLowerCase()
            && labels.has(t.sourceLabel) && labels.has(t.targetLabel) && rels.has(t.relationship)&& t.source.length <= 50 && t.target.length <= 50);

    console.log(`\nKept ${clean.length} clean triples:`);
    console.log(clean);
    const driver = neo4j.driver(process.env.NEO4J_URI, neo4j.auth.basic(process.env.NEO4J_USERNAME, process.env.NEO4J_PASSWORD));

    try{
      session = driver.session();
      console.log("Connected to neo4j successfully");
    }catch (err) {
      console.log("Error in connecting to Neo4j database", err.message);
    }

    try{
      for(const t of clean){
        await session.run(
          `MERGE (s:${t.sourceLabel} {name: $source})
           MERGE (e:${t.targetLabel} {name: $target})
           MERGE (s)-[r:${t.relationship}]->(e)
           ON CREATE SET r.chunk = $chunk`,
           {source: t.source, target: t.target , chunk: neo4j.int(targetIndex)}
        );
      }
      console.log(`\nSaved ${clean.length} triples to Neo4j!`);
    } finally {
        await session.close();
        await driver.close();
    }


} catch (err) {
    console.error("\nJSON Parse Error:", err.message);
}
}

main().catch(err => console.error("Extraction Error:", err));