const dns = require('dns');
dns.setServers(['8.8.8.8', '8.8.4.4']);

require('dotenv').config();
const neo4j = require('neo4j-driver');
 
const driver = neo4j.driver(
    process.env.NEO4J_URI,
    neo4j.auth.basic(process.env.NEO4J_USERNAME, process.env.NEO4J_PASSWORD)
);

async function runCypher() {
    // Open a session to execute Cypher statements
    const session = driver.session();

    try {
        // 1. Write a relationship using MERGE (idempotent: safe to run multiple times)
        console.log("1. Creating nodes and relationship...");
        await session.run(
            `
            MERGE (org:Organization {name: $orgName})
            MERGE (risk:Risk {name: $riskName})
            MERGE (org)-[:FACES_RISK {severity: $severity}]->(risk)
            `,
            {
                orgName: "St Barnabas CE Multi Academy Trust",
                riskName: "Cyber Security",
                severity: "High"
            }
        );
        
        await session.run(
            `
            MERGE (org:Organization {name: $orgName})
            MERGE (risk:Risk {name: $riskName})
            MERGE (org)-[:FACES_RISK {severity: $severity}]->(risk)
            `,
            {
                orgName: "niamt",
                riskName: "Cyber Security",
                severity: "medium"
            }
        );

        // 2. Read & traverse the graph using MATCH
        console.log("2. Querying the graph...");
        const result = await session.run(
            `
            MATCH (org:Organization)-[r:FACES_RISK]->(risk:Risk)
            RETURN org.name AS organization, type(r) AS relationship, risk.name AS risk, r.severity AS severity
            `
        );

        // 3. Print each matched path
        result.records.forEach(record => {
            console.log(
                `${record.get('organization')} --[${record.get('relationship')} (${record.get('severity')})]--> ${record.get('risk')}`
            );
        });
    } catch (error) {
        console.error("Cypher Error:", error);
    } finally {
        await session.close();
        await driver.close();
    }
}

runCypher();