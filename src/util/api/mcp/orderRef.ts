import crypto from 'crypto';

// Cart and payment ids can unlock buyer data, so agents only ever see this hash of them.
// eslint-disable-next-line import/prefer-default-export
export function getOrderRef(paymentId: string): string {
  return crypto.createHash('sha256').update(paymentId).digest('hex').slice(0, 16);
}
