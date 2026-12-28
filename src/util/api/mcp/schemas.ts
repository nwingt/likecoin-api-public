/* eslint-disable camelcase -- OAuth request field names */
import { z } from 'zod';
import { ValidationError } from '../../ValidationError';

const param = z.string().min(1).max(2048);
const state = z.string().max(4096).optional();

export const DenyBodySchema = z.object({
  client_id: param,
  redirect_uri: param,
  state,
});

export const PreviewBodySchema = z.object({
  client_id: param,
  redirect_uri: param,
  // Left to parseScope, so a missing scope is reported as INVALID_SCOPE.
  scope: z.string().optional(),
  resource: param,
});

export const ApproveBodySchema = PreviewBodySchema.extend({
  code_challenge: param,
  code_challenge_method: z.literal('S256'),
  state,
});

export const TokenBodySchema = z.discriminatedUnion('grant_type', [
  z.object({
    grant_type: z.literal('authorization_code'),
    code: param,
    client_id: param,
    redirect_uri: param,
    code_verifier: param,
    resource: param,
  }),
  z.object({
    grant_type: z.literal('refresh_token'),
    refresh_token: param,
    client_id: param,
    resource: param.optional(),
  }),
]);

export const RevokeBodySchema = z.object({ token: param });

export function parseRequest<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new ValidationError('INVALID_REQUEST', 400);
  return result.data;
}
