import {
  describe, it, expect, vi,
} from 'vitest';
import '../../src/routes/mcp';

const limiters = vi.hoisted(() => [] as Array<[number, (req: any) => string | undefined]>);

vi.mock('../../src/util/api/mcp/rateLimit', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/util/api/mcp/rateLimit')>(),
  createLimiter: (limit: number, getKey: (req: any) => string | undefined) => {
    limiters.push([limit, getKey]);
    return (req: unknown, res: unknown, next: () => void) => next();
  },
}));

describe('MCP endpoint rate limit', () => {
  it('allows 60 requests a minute per grant', () => {
    const perGrant = limiters.filter(([, getKey]) => getKey({ headers: {}, mcp: { grantId: 'g' } }) === 'g');
    expect(perGrant.map(([limit]) => limit)).toEqual([60]);
  });
});
