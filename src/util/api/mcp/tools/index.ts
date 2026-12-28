import type * as z from 'zod-v4';
import { getBookTool, listBooksTool } from './books';
import { getSalesReportTool, listOrdersTool } from './sales';
import type { McpGrantContext } from '../grant';
import type { McpScope } from '../scopes';

export interface McpTool<I = unknown> {
  name: string;
  description: string;
  scope: McpScope;
  inputSchema: z.ZodType<I>;
  handler(ctx: McpGrantContext, input: I): Promise<unknown>;
}

export const MCP_TOOLS: McpTool<any>[] = [
  listBooksTool, getBookTool, listOrdersTool, getSalesReportTool,
];
