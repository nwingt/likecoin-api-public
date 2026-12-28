import * as z from 'zod-v4';
import { ValidationError } from '../../ValidationError';
import { getNftBookInfo, isNonNFTProduct } from '../likernft/book';
import type { McpGrantContext } from './grant';
import type { NFTBookListingInfo } from '../../../types/book';

// Alphanumeric only, so a `/` can never reach doc() as another Firestore path.
export const ClassIdSchema = z.string().max(100).regex(/^[a-zA-Z0-9]+$/);

// Owner only, moderators are out of scope, and so is merch.
// Answered as not found, so the existence of others' listings is not revealed.
export async function getOwnedBookInfo(
  ctx: McpGrantContext,
  classId: string,
): Promise<{ classId: string; bookInfo: NFTBookListingInfo }> {
  const notFound = new ValidationError('CLASS_ID_NOT_FOUND', 404);
  if (!ClassIdSchema.safeParse(classId).success) throw notFound;
  const normalizedClassId = classId.toLowerCase();
  const bookInfo = await getNftBookInfo(normalizedClassId);
  if (bookInfo.ownerWallet !== ctx.wallet || isNonNFTProduct(bookInfo)) throw notFound;
  return { classId: normalizedClassId, bookInfo };
}
