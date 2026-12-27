const dns = require("dns");
dns.setServers(['8.8.8.8','8.8.4.4']);

require('dotenv').config();
const fs = require('fs');

const pdf = require('pdf-parse');
const {RecursiveCharacterTextSplitter} = require('@langchain/textsplitters');
const {ChatOllama} = require('@/langchain/ollama');
const PdfParse = require("pdf-parse");

async function main() {
  console.log("1. Parsing and chunking PDF...");
  const dataBuffer = fs.readFileSync('2023-24 Financial Statement.pdf');
  const parser = new PdfParse({data: dataBuffer});
  const result = await parser.getText();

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
      model:"llama3.2",
      baseUrl: process.env.OLLAMA_BASE_URL || "http://localhost:11434",
      temperature: 0,
      format: "json",
    });

    const prompt = `
Extract key financial and governance entities and their relationships from the CURRENT TEXT below.
Use ONLY these entity labels: Organization, Risk, Person, Committee, Policy, Control.
Use ONLY these relationship types: FACES_RISK, OVERSEES, MITIGATED_BY, MITIGATES, HAS_POLICY, GOVERNED_BY, OPERATES.
Do NOT extract generic pronouns like "it", "they", "this", or "the company". Use the full entity name when clear from context.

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


console.log("3. Calling local llama3.2 (typically takes 15 - 45 s)...");
const response = await llm.invoke(prompt);

console.log("\n--- RAW MODEL OUTPUT ---");
    console.log(response.content);

    try {
        const parsed = JSON.parse(response.content);
        console.log(`\nParsed cleanly! Found ${parsed.triples?.length || 0} raw triples.`);
    } catch (err) {
        console.error("\nJSON Parse Error:", err.message);
    }
}

main().catch(err => console.error("Extraction Error:", err));