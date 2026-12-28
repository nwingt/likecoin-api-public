import { ValidationError } from '../../ValidationError';
import { getNftBookInfo, isNonNFTProduct } from '../likernft/book';
import type { McpGrantContext } from './grant';
import type { NFTBookListingInfo } from '../../../types/book';

// Owner only, moderators are out of scope, and so is merch.
// Answered as not found, so the existence of others' listings is not revealed.
// eslint-disable-next-line import/prefer-default-export
export async function getOwnedBookInfo(
  ctx: McpGrantContext,
  classId: string,
): Promise<NFTBookListingInfo> {
  const bookInfo = await getNftBookInfo(classId.toLowerCase());
  if (bookInfo.ownerWallet !== ctx.wallet || isNonNFTProduct(bookInfo)) {
    throw new ValidationError('CLASS_ID_NOT_FOUND', 404);
  }
  return bookInfo;
}
