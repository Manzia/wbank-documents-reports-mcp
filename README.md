# World Bank Documents & Reports MCP server (unofficial)

> **Unofficial. Not affiliated with, endorsed by or operated on behalf of the World Bank.** This server
> reads the World Bank's public [Documents & Reports](https://documents.worldbank.org/en/publication/documents-reports/api)
> and Projects APIs. The documents and data belong to the World Bank and are subject to its terms of use.

A public [MCP](https://modelcontextprotocol.io) server that lets an AI assistant search the World Bank's
public documents and projects and read them with page citations. There is nothing to install and no
sign-in: you add one URL.

```text
https://worldbank-mcp.manzia.com/mcp
```

## Add to Claude, ChatGPT or Gemini

| App | Steps |
|---|---|
| **Claude** (web, desktop: Chat and Cowork) | Customize → Plugins → Add → **Add custom connector** → enter a name (e.g. "World Bank documents") and the URL → Continue. No sign-in. |
| **ChatGPT** (web) | Plugins → Add → **Add custom MCP server** → enter the URL → choose **No authentication**. |
| **Gemini** (web) | Connectors → **+ Custom** → enter the URL as the MCP Server URL → Next → Connect. |
| **Other clients** (Claude Code, Gemini CLI, …) | Add the same URL as a remote MCP server over Streamable HTTP, e.g. `claude mcp add --transport http worldbank https://worldbank-mcp.manzia.com/mcp`. |

Once added, five tools appear (some apps prefix them with `wb___`). All are read-only: they never
change anything, and the server stores nothing between calls. Its operational logs are kept for 30
days.

| Tool | What it does |
|---|---|
| `search_documents` | Finds Documents & Reports records by keywords, country, region, document type, date, language, author or project |
| `search_projects` | Finds World Bank projects by country, region, sector, status and dates |
| `get_project` | A project's profile: objective, agencies, key dates, financing, latest disclosed ratings and documents |
| `read_document` | Reads a public document in parts: its outline, the pages that answer a question, or the pages you ask for |
| `retrieve_skill` | Step-by-step guidance for multi-step research, such as a project briefing or lessons across completion reports |

## Try it

- *Find World Bank reports on digital learning in Uganda since 2020.*
- *Brief me on P170132: objective, implementing agencies, commitment, closing date and latest public implementation update.*
- *Across recently closed urban transport projects in Latin America, what recurring implementation lessons appear in completion reports?*

Answers cite each document's title, date, report number, pages and link, so you can check them against
the source. Ask for page numbers if your assistant leaves them out.

## Good to know

- **Only public documents.** Anything the World Bank hasn't disclosed can't be found. "Latest" means the
  latest *disclosed* document.
- **Fair use.** Requests are rate-limited per IP address and per tool. If you hit a limit, wait a few
  minutes and try again.

## For developers

An AWS SAM project: Amazon CloudFront and AWS WAF in front of an Amazon Bedrock AgentCore Gateway, which
calls an MCP server on AWS Lambda (Node.js, TypeScript). The code is in `mcp-server/`; the design is in
`context/design/wbank-mcp-architecture.md`.
