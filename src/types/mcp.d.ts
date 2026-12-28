declare namespace Express {
  export interface Request {
    mcp?: import('../util/api/mcp/grant').McpGrantContext;
  }
}
