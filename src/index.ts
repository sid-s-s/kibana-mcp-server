import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
    CallToolRequestSchema,
    ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { Client } from "@elastic/elasticsearch";
import axios from "axios";
import * as fs from "fs";
import * as path from "path";

// ==========================================
// CONFIGURATION & ENVIRONMENT
// ==========================================
const ELASTIC_URL = process.env.ELASTIC_URL || 'http://localhost:9200';
const ELASTIC_API_KEY = process.env.ELASTIC_API_KEY;
const KIBANA_URL = process.env.KIBANA_URL || 'http://localhost:5601';

// TODO: If your organization uses self-signed certificates for internal Elastic clusters, 
// you must configure the TLS/SSL settings here.
const esClientConfig: any = {
    node: ELASTIC_URL,
    auth: ELASTIC_API_KEY ? { apiKey: ELASTIC_API_KEY } : undefined,
    // tls: {
    //   ca: fs.readFileSync(process.env.ELASTIC_CA_CERT_PATH),
    //   rejectUnauthorized: true
    // }
};

const esClient = new Client(esClientConfig);

const kibanaHeaders: Record<string, string> = {
    'kbn-xsrf': 'true',
    'Content-Type': 'application/json'
};

if (ELASTIC_API_KEY) {
    kibanaHeaders['Authorization'] = `ApiKey ${ELASTIC_API_KEY}`;
} else {
    console.error("WARNING: No ELASTIC_API_KEY provided. Kibana dashboard creation and Elastic queries may fail in production.");
}

// ==========================================
// MCP SERVER INITIALIZATION
// ==========================================
const server = new Server(
    {
        name: "kibana-mcp-server",
        version: "1.0.0",
    },
    {
        capabilities: {
            tools: {},
        },
    }
);

// ==========================================
// TOOL REGISTRY
// ==========================================
server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
        tools: [
            {
                name: "search_logs",
                description: "Search logs matching keywords within a time range",
                inputSchema: {
                    type: "object",
                    properties: {
                        keyword: { type: "string", description: "Keyword or lucene query to search for" },
                        hoursBack: { type: "number", description: "Number of hours to look back" },
                        // TODO: Update the default index description if your team uses a specific prefix (e.g. 'bank-app-*')
                        index: { type: "string", description: "Elasticsearch index pattern, e.g. 'logs-*'" }
                    },
                    required: ["keyword", "hoursBack", "index"]
                }
            },
            {
                name: "get_log_details",
                description: "Retrieve the full, raw JSON of a specific log event",
                inputSchema: {
                    type: "object",
                    properties: {
                        index: { type: "string", description: "The index containing the document" },
                        documentId: { type: "string", description: "The _id of the document" }
                    },
                    required: ["index", "documentId"]
                }
            },
            {
                name: "analyze_service_health",
                description: "Aggregate logs to determine error vs. success rates",
                inputSchema: {
                    type: "object",
                    properties: {
                        serviceName: { type: "string", description: "Name of the service to analyze" },
                        hoursBack: { type: "number", description: "Number of hours to look back" },
                        index: { type: "string", description: "Elasticsearch index pattern" }
                    },
                    required: ["serviceName", "hoursBack", "index"]
                }
            },
            {
                name: "scan_code_for_apis",
                description: "Scans a local project directory to discover REST APIs",
                inputSchema: {
                    type: "object",
                    properties: {
                        projectPath: { type: "string", description: "Absolute path to the local source code" }
                    },
                    required: ["projectPath"]
                }
            },
            {
                name: "create_api_dashboard",
                description: "Generate a Kibana Dashboard tracking specific endpoints",
                inputSchema: {
                    type: "object",
                    properties: {
                        dashboardName: { type: "string", description: "Name of the new dashboard" },
                        endpoints: {
                            type: "array",
                            items: { type: "string" },
                            description: "Array of endpoint strings, e.g. ['GET /api/v1/accounts']"
                        }
                    },
                    required: ["dashboardName", "endpoints"]
                }
            }
        ]
    };
});

// ==========================================
// TOOL EXECUTIONS
// ==========================================
server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;

    try {
        if (name === "search_logs") {
            const { keyword, hoursBack, index } = args as { keyword: string; hoursBack: number; index: string };

            const response = await esClient.search({
                index,
                query: {
                    bool: {
                        must: [{ query_string: { query: keyword } }],
                        filter: [{ range: { "@timestamp": { gte: `now-${hoursBack}h/h` } } }]
                    }
                },
                size: 50 // TODO: Adjust payload size limit based on your LLM context window limits
            });

            const logs = response.hits.hits.map(h => {
                const source = h._source as any;
                // TODO: Map to your specific log structure. E.g., if you use nested JSON fields for log levels, adjust here.
                return `[${source['@timestamp']}] ID: ${h._id} | ${source.level || source['log.level'] || 'INFO'}: ${source.message || JSON.stringify(source)}`;
            }).join('\n');

            return {
                content: [{ type: "text", text: logs || "No logs found for this query within the time range." }]
            };
        }

        if (name === "get_log_details") {
            const { index, documentId } = args as { index: string; documentId: string };
            const response = await esClient.get({ index, id: documentId });

            return {
                content: [{ type: "text", text: JSON.stringify(response._source, null, 2) }]
            };
        }

        if (name === "analyze_service_health") {
            const { serviceName, hoursBack, index } = args as { serviceName: string; hoursBack: number; index: string };
            const response = await esClient.search({
                index,
                query: {
                    bool: {
                        must: [{ match: { "service.name": serviceName } }],
                        filter: [{ range: { "@timestamp": { gte: `now-${hoursBack}h/h` } } }]
                    }
                },
                size: 0,
                aggs: {
                    status_codes: {
                        terms: { field: "http.response.status_code" } // TODO: Update field name if your bank uses a custom schema (e.g. 'response.status')
                    },
                    log_levels: {
                        terms: { field: "log.level" }
                    }
                }
            });

            return {
                content: [{ type: "text", text: JSON.stringify(response.aggregations, null, 2) }]
            };
        }

        if (name === "scan_code_for_apis") {
            const { projectPath } = args as { projectPath: string };
            const endpoints: string[] = [];

            async function walk(currentPath: string) {
                let entries;
                try {
                    entries = await fs.promises.readdir(currentPath, { withFileTypes: true });
                } catch (err) {
                    console.error(`Failed to read directory ${currentPath}:`, err);
                    return;
                }

                for (const entry of entries) {
                    const fullPath = path.join(currentPath, entry.name);
                    if (entry.isDirectory() && entry.name !== 'node_modules' && entry.name !== '.git' && entry.name !== 'target' && entry.name !== 'build') {
                        await walk(fullPath);
                    } else if (entry.isFile()) {
                        const ext = path.extname(entry.name);
                        if (ext === '.java' || ext === '.ts' || ext === '.js') {
                            const content = await fs.promises.readFile(fullPath, 'utf-8');

                            // Basic Java Spring annotations
                            const javaRegex = /@(Get|Post|Put|Delete|Patch)Mapping\(\s*["']([^"']+)["']\s*\)/g;
                            let match;
                            while ((match = javaRegex.exec(content)) !== null) {
                                endpoints.push(`${match[1].toUpperCase()} ${match[2]}`);
                            }

                            // Basic Node/Express methods
                            const nodeRegex = /(?:app|router)\.(get|post|put|delete|patch)\(\s*['"]([^'"]+)['"]/g;
                            while ((match = nodeRegex.exec(content)) !== null) {
                                endpoints.push(`${match[1].toUpperCase()} ${match[2]}`);
                            }

                            // TODO: If you use .NET (C#) in your team, add a Regex here for `[HttpGet("route")]` parsing.
                        }
                    }
                }
            }

            await walk(projectPath);
            const uniqueEndpoints = [...new Set(endpoints)];
            return {
                content: [{ type: "text", text: `Found ${uniqueEndpoints.length} endpoints:\n${uniqueEndpoints.join('\n')}` }]
            };
        }

        if (name === "create_api_dashboard") {
            const { dashboardName, endpoints } = args as { dashboardName: string; endpoints: string[] };

            const markdownPanel = {
                gridData: { x: 0, y: 0, w: 24, h: 10, i: "1" },
                version: "8.0.0",
                panelIndex: "1",
                type: "markdown",
                panelRefName: "panel_0",
                embeddableConfig: {
                    markdown: `# ${dashboardName}\n\nThis dashboard monitors the following dynamically discovered endpoints:\n` +
                        endpoints.map(e => `- \`${e}\``).join('\n')
                    // TODO: Add Lens visualizations here programmatically (e.g. visualizing latency over time for these exact endpoints).
                }
            };

            const panelsJSON = JSON.stringify([markdownPanel]);

            const payload = {
                attributes: {
                    title: dashboardName,
                    hits: 0,
                    description: "Auto-generated MVP dashboard for discovered APIs",
                    panelsJSON,
                    optionsJSON: '{"useMargins":true,"hidePanelTitles":false}',
                    version: 1,
                    timeRestore: false
                }
            };

            try {
                const res = await axios.post(`${KIBANA_URL}/api/saved_objects/dashboard`, payload, {
                    headers: kibanaHeaders
                });

                const dashboardId = res.data.id;
                const dashboardUrl = `${KIBANA_URL}/app/dashboards#/view/${dashboardId}`;

                return {
                    content: [{ type: "text", text: `Success! Dashboard created at:\n${dashboardUrl}` }]
                };
            } catch (axiosErr: any) {
                console.error("Kibana API Error:", axiosErr.response?.data || axiosErr.message);
                return {
                    content: [{ type: "text", text: `Failed to create Kibana dashboard: ${axiosErr.response?.data?.message || axiosErr.message}` }],
                    isError: true
                };
            }
        }

        return {
            content: [{ type: "text", text: `Unknown tool: ${name}` }],
            isError: true,
        };
    } catch (error: any) {
        console.error(`Error executing ${name}:`, error);
        return {
            content: [{ type: "text", text: `Error executing ${name}: ${error.message}` }],
            isError: true,
        };
    }
});

// ==========================================
// SERVER STARTUP
// ==========================================
async function main() {
    const transport = new StdioServerTransport();
    await server.connect(transport);

    // Stderr is used for logging in MCP without breaking the stdout JSON protocol
    console.error("Kibana MCP Server running...");
    if (!ELASTIC_URL) console.error("TODO: Please ensure ELASTIC_URL is set in your environment variables.");
}

main().catch(error => {
    console.error("Fatal error starting server:", error);
    process.exit(1);
});
