import type { z } from 'zod';
import { likeNFTBookUserCollection } from '../../../firebase';
import { filterBookPurchaseCommission } from '../../../ValidationHelper';
import type { BookUserCommissionsResponseSchema } from './schemas';
import type { BookPurchaseCommission } from '../../../../types/book';

export const COMMISSIONS_LIST_LIMIT = 250;

export async function listBookCommissions(
  wallet: string,
): Promise<z.infer<typeof BookUserCommissionsResponseSchema>> {
  const commissionQuery = await likeNFTBookUserCollection
    .doc(wallet)
    .collection('commissions')
    .orderBy('timestamp', 'desc')
    .limit(COMMISSIONS_LIST_LIMIT)
    .get();
  const list = commissionQuery.docs.map((doc) => {
    const data = doc.data();
    data.id = doc.id;
    return data as BookPurchaseCommission;
  }).map((data) => filterBookPurchaseCommission(data, {
    includeBuyerEmail: data.ownerWallet === wallet,
  }));
  return { commissions: list };
}
