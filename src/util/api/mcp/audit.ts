import type { Request } from 'express';
import { PUBSUB_TOPIC_MISC } from '../../../constant';
import publisher from '../../gcloudPub';
import { ClassIdSchema } from './ownership';
import type { McpGrantContext } from './grant';
import { MCP_TOOLS } from './tools';

// Of what the client sent, only the schema's own key names and a well-formed class id are kept.
// Not awaited by callers, and never rejects, so auditing cannot delay or fail a call.
// eslint-disable-next-line import/prefer-default-export
export async function publishToolCallAudit(
  req: Request,
  ctx: McpGrantContext,
  {
    name, args, outcome, startedAt,
  }: { name: unknown; args: unknown; outcome: string; startedAt: number },
): Promise<void> {
  try {
    const input = (args && typeof args === 'object' && !Array.isArray(args) ? args : {}) as Record<string, unknown>;
    const classId = ClassIdSchema.safeParse(input.classId);
    const tool = MCP_TOOLS.find((t) => t.name === name);
    const knownKeys = Object.keys((tool?.inputSchema as { shape?: object })?.shape ?? {});
    const keys = Object.keys(input);
    const argKeys = keys.filter((key) => knownKeys.includes(key));
    await publisher.publish(PUBSUB_TOPIC_MISC, req, {
      logType: 'MCPToolCall',
      wallet: ctx.wallet,
      grantId: ctx.grantId,
      clientId: ctx.clientId,
      tool: tool?.name ?? 'unknown',
      isError: outcome !== 'success',
      outcome,
      durationMs: Date.now() - startedAt,
      argKeys,
      unknownArgCount: keys.length - argKeys.length,
      ...(classId.success ? { classId: classId.data } : {}),
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(err);
  }
}
