const dns = require('dns');
dns.setServers(['8.8.8.8', '8.8.4.4']);

require("dotenv").config();
const neo4j = require("neo4j-driver");

const driver = neo4j.driver(
  process.env.NEO4J_URI,
  neo4j.auth.basic(process.env.NEO4J_USERNAME, process.env.NEO4J_PASSWORD)
);

async function testConnection() {
  try{
    const serverInfo = await driver.getServerInfo();
    console.log("Connected to Neo4j AuraDB successfully!");
    
    console.log("Server address: ",serverInfo.address);
  } catch (error) {
    console.error("Neo4j Connection Error: ", error);
  } finally {
    await driver.close();
  }
  
}

testConnection();