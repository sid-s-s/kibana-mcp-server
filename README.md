# Kibana Log Analysis & API Dashboard MCP Server

An MCP (Model Context Protocol) server designed for banking and enterprise developers to integrate AI assistants with Elasticsearch, Kibana, and local codebases.

## Features
- **`search_logs`**: Search Elasticsearch indices using keywords and Lucene queries.
- **`get_log_details`**: Retrieve the full un-truncated JSON of specific log events.
- **`analyze_service_health`**: Aggregate error rates, success rates, and HTTP status codes for a given service.
- **`scan_code_for_apis`**: Scans your local Spring Boot (Java) or Express (Node.js) project to dynamically discover `@GetMapping` or `app.get()` routes.
- **`create_api_dashboard`**: Programmatically generates a Kibana dashboard visualizing the dynamically discovered endpoints using the Kibana Saved Objects API.

## Installation
1. Ensure you have Node.js installed.
2. Clone/move into this directory.
3. Run `npm install`
4. Run `npm run build`

## Configuration
Set the following environment variables when running the server:
- `ELASTIC_URL`: URL to your Elasticsearch cluster (default: `http://localhost:9200`)
- `ELASTIC_API_KEY`: API key for Elasticsearch and Kibana auth (Optional, but required for secure clusters). Ensure this key has `read` access to the indices, and `all` access to the Kibana Saved Objects API for creating dashboards.
- `KIBANA_URL`: URL to your Kibana instance (default: `http://localhost:5601`)

## Usage with Claude Desktop / Cursor
Add the following configuration to your `claude_desktop_config.json` or Cursor MCP settings:

```json
{
  "mcpServers": {
    "kibana-logs": {
      "command": "node",
      "args": ["/Users/sidhu/.gemini/antigravity/scratch/kibana-mcp-server/build/index.js"],
      "env": {
        "ELASTIC_URL": "https://your-bank-cluster:9200",
        "ELASTIC_API_KEY": "your_secure_api_key",
        "KIBANA_URL": "https://your-bank-kibana:5601"
      }
    }
  }
}
```

## Security Considerations
In a regulated environment (like banking), do not give the `ELASTIC_API_KEY` delete privileges. It should be granted read-only access to specific log indices (`logs-*`, `app-*`) and permission to create Kibana Saved Objects (dashboards).
